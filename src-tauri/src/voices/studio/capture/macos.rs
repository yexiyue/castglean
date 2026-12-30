use super::{
    Acquire, Arc, Control, Duration, INTERRUPTED, Instant, PERMISSION, Pipe, Sources, UNAVAILABLE,
    UNSUPPORTED,
};
use std::ffi::{CStr, CString, c_char, c_void};

type Native = *mut c_void;
type Add = extern "C" fn(Native, *const c_char, *const c_char);
unsafe extern "C" {
    fn tt_outputs(add: Add, context: Native) -> i32;
    fn tt_inputs(add: Add, context: Native);
    fn tt_prepare(
        source: *const c_char,
        pipe: *const c_void,
        push: extern "C" fn(*const c_void, *const f32, usize, u32, u32),
        result: *mut Native,
    ) -> i32;
    fn tt_play(tap: Native) -> i32;
    fn tt_alive(tap: Native) -> bool;
    fn tt_close(tap: Native);
}

fn check(status: i32) -> Result<(), String> {
    match status {
        0 => Ok(()),
        1 => Err(UNSUPPORTED.into()),
        2 => Err(PERMISSION.into()),
        _ => Err(UNAVAILABLE.into()),
    }
}

extern "C" fn add(context: Native, key: *const c_char, label: *const c_char) {
    // SAFETY: synchronous enumeration lends both UTF-8 strings for this call.
    unsafe {
        let list = &mut *context.cast::<Sources>();
        if let (Ok(key), Ok(label)) = (CStr::from_ptr(key).to_str(), CStr::from_ptr(label).to_str())
        {
            list.push((key.to_owned(), label.to_owned()));
        }
    }
}

pub(super) fn inputs() -> Sources {
    let mut list = Sources::new();
    // SAFETY: tt_inputs never retains the pointer.
    unsafe { tt_inputs(add, (&raw mut list).cast()) };
    list
}

pub(super) fn sources() -> Result<Sources, String> {
    let mut list = Sources::new();
    // SAFETY: tt_outputs never retains the pointer.
    check(unsafe { tt_outputs(add, (&raw mut list).cast()) })?;
    Ok(list)
}

pub(super) struct Tap {
    handle: Native,
    pipe: Arc<Pipe>,
    checked: Instant,
}
impl Drop for Tap {
    fn drop(&mut self) {
        // SAFETY: stop and unregister the IOProc before releasing its Arc.
        unsafe { tt_close(self.handle) }
    }
}

extern "C" fn push(pipe: *const c_void, data: *const f32, count: usize, rate: u32, channels: u32) {
    // SAFETY: tap.m provides count interleaved float samples for this callback only.
    unsafe {
        (*pipe.cast::<Pipe>()).push(
            std::slice::from_raw_parts(data.cast(), count * 4),
            rate,
            channels as usize,
        );
    }
}

pub(super) fn open(source: &str, pipe: Arc<Pipe>, state: &Control) -> Result<Tap, String> {
    let key = CString::new(source).map_err(|_| UNAVAILABLE)?;
    let mut tap = Tap {
        handle: std::ptr::null_mut(),
        pipe,
        checked: Instant::now(),
    };
    // SAFETY: the native side borrows the pipe until tt_close, including partial startup.
    unsafe {
        check(tt_prepare(
            key.as_ptr(),
            Arc::as_ptr(&tap.pipe).cast(),
            push,
            &mut tap.handle,
        ))?;
        if state.stop.load(Acquire) {
            return Err(INTERRUPTED.into());
        }
        check(tt_play(tap.handle))?;
    }
    Ok(tap)
}

impl super::Device for Tap {
    fn pump(&mut self) -> Result<(), ()> {
        if self.pipe.failed.load(Acquire) {
            return Err(());
        }
        if self.checked.elapsed() >= Duration::from_millis(100) {
            self.checked = Instant::now();
            // SAFETY: the worker still owns this tap.
            if !unsafe { tt_alive(self.handle) } {
                return Err(());
            }
        }
        Ok(())
    }
}
