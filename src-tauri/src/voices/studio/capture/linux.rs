//! Runtime-loaded PipeWire. Require an Audio/Sink with actual monitor
//! ports, bind by object.serial (not a reusable global id), and never
//! reconnect or fall back to another source.
use super::{
    Acquire, Arc, Control, Duration, INTERRUPTED, PERMISSION, Pipe, UNAVAILABLE, UNSUPPORTED,
};
use kodecs_pipewire::{
    self as pw,
    context::ContextRc,
    core::CoreRc,
    loop_::Timeout,
    main_loop::MainLoopRc,
    registry::RegistryRc,
    spa::{
        buffer::ChunkFlags,
        meta::MetaType,
        param::{
            ParamType,
            audio::{AudioChannel, AudioFormat, AudioInfoRaw},
        },
        pod::{Object, PodBuf, Value},
        utils::SpaTypes,
    },
    stream::{Connect, Input, InputStream, StreamFlags, StreamListener, StreamState},
    types::ObjectType,
};
use std::{
    cell::{Cell, RefCell},
    collections::BTreeMap,
    rc::Rc,
    time::Instant,
};

fn error(e: pw::Error) -> String {
    match e {
        pw::Error::Load(_) => UNSUPPORTED,
        pw::Error::Core { res: -1 | -13, .. } => PERMISSION,
        pw::Error::SpaError(e) if matches!(e.raw_os_error(), 1 | 13) => PERMISSION,
        _ => UNAVAILABLE,
    }
    .into()
}

#[derive(Default)]
struct Graph {
    sinks: BTreeMap<u32, (String, String)>,
    monitors: BTreeMap<u32, u32>,
    watched: Option<u32>,
    lost: bool,
}
impl Graph {
    fn available(&self) -> impl Iterator<Item = (u32, &(String, String))> {
        self.sinks.iter().filter_map(|(&id, entry)| {
            self.monitors
                .values()
                .any(|&node| node == id)
                .then_some((id, entry))
        })
    }
    fn remove(&mut self, id: u32) {
        let parent = self.monitors.remove(&id);
        self.sinks.remove(&id);
        if self
            .watched
            .is_some_and(|target| target == id || Some(target) == parent)
        {
            self.lost = true;
        }
    }
}

struct Registry {
    graph: Rc<RefCell<Graph>>,
    _listener: pw::registry::Listener,
    _registry: RegistryRc,
    core: CoreRc,
    main: MainLoopRc,
}

fn registry() -> Result<Registry, String> {
    pw::load().map_err(|_| UNSUPPORTED)?;
    let main = MainLoopRc::new(None).map_err(error)?;
    let context = ContextRc::new(&main, None).map_err(error)?;
    let core = context.connect_rc(None).map_err(error)?;
    let registry = core.get_registry_rc().map_err(error)?;
    let graph = Rc::new(RefCell::new(Graph::default()));
    let add = graph.clone();
    let remove = graph.clone();
    let listener = registry
        .add_listener_local()
        .global(move |obj| {
            let Some(p) = obj.props else {
                return;
            };
            let mut graph = add.borrow_mut();
            match obj.type_ {
                ObjectType::Node if p.get("media.class") == Some("Audio/Sink") => {
                    let Some(serial) = p.get("object.serial").and_then(|v| v.parse::<u64>().ok())
                    else {
                        return;
                    };
                    let Some(name) = p
                        .get("node.description")
                        .or_else(|| p.get("node.nick"))
                        .or_else(|| p.get("node.name"))
                    else {
                        return;
                    };
                    graph
                        .sinks
                        .insert(obj.id, (serial.to_string(), name.to_owned()));
                }
                ObjectType::Port
                    if p.get("port.direction") == Some("out")
                        && (p.get("port.monitor") == Some("true")
                            || p.get("port.name")
                                .is_some_and(|n| n.starts_with("monitor_"))) =>
                {
                    if let Some(node) = p.get("node.id").and_then(|n| n.parse().ok()) {
                        graph.monitors.insert(obj.id, node);
                    }
                }
                _ => (),
            }
        })
        .global_remove(move |id| remove.borrow_mut().remove(id))
        .register();
    core.roundtrip(Duration::from_secs(2)).map_err(error)?;
    Ok(Registry {
        graph,
        _listener: listener,
        _registry: registry,
        core,
        main,
    })
}

pub(super) fn sources() -> Result<Vec<(String, String)>, String> {
    let registry = registry()?;
    Ok(registry
        .graph
        .borrow()
        .available()
        .map(|(_, entry)| entry.clone())
        .collect())
}

// CPAL 0.16's ALSA iterator opens PCM handles even when only reading names.
// Read card metadata instead. The logical default can also route to a sound
// server with no physical cards, and is only resolved at explicit start.
pub(super) fn inputs() -> super::Sources {
    let mut inputs = vec![("default".into(), "default".into())];
    let Ok(cards) = std::fs::read_to_string("/proc/asound/cards") else {
        return inputs;
    };
    for line in cards.lines() {
        let Some((index, card)) = line.split_once('[') else {
            continue;
        };
        let Ok(index) = index.trim().parse::<u32>() else {
            continue;
        };
        let Some((key, description)) = card.split_once(']') else {
            continue;
        };
        let Some((_, name)) = description.split_once(" - ") else {
            continue;
        };
        // CPAL maps plughw:<card> to PCM device 0.
        if std::path::Path::new(&format!("/proc/asound/card{index}/pcm0c")).is_dir() {
            inputs.push((format!("device:{}", key.trim()), name.trim().to_owned()));
        }
    }
    inputs
}

pub(super) struct Monitor {
    _listener: StreamListener<Input>,
    _errors: pw::core::Listener,
    stream: InputStream,
    registry: Registry,
}

pub(super) fn open(source: &str, pipe: Arc<Pipe>, state: &Control) -> Result<Monitor, String> {
    let registry = registry()?;
    let id = registry
        .graph
        .borrow()
        .available()
        .find(|(_, v)| v.0 == source)
        .map(|(id, _)| id)
        .ok_or(UNAVAILABLE)?;
    registry.graph.borrow_mut().watched = Some(id);
    let props = pw::properties::properties! {
        "media.type" => "Audio", "media.category" => "Capture",
        "stream.capture.sink" => "true", "target.object" => source,
        "node.dont-fallback" => "true", "node.dont-reconnect" => "true",
        "node.dont-move" => "true"
    };
    let stream = InputStream::new(registry.core.clone(), "TaleTwill", props).map_err(error)?;
    let mut audio = AudioInfoRaw::new();
    audio.set_format(AudioFormat::F32LE);
    audio.set_rate(48_000);
    audio.set_channels(2).map_err(|_| UNSUPPORTED)?;
    let mut positions = audio.position();
    positions[..2].copy_from_slice(&[AudioChannel::FL, AudioChannel::FR]);
    audio.set_position(positions);
    let offer = PodBuf::new(&Value::Object(Object {
        type_: SpaTypes::ObjectParamFormat.as_raw(),
        id: ParamType::EnumFormat.as_raw(),
        properties: audio.into(),
    }))
    .map_err(|_| UNSUPPORTED)?;
    let failed = pipe.clone();
    let failure = Rc::new(Cell::new(UNAVAILABLE));
    let code = failure.clone();
    let errors = registry
        .core
        .add_listener_local()
        .error(move |_, _, res, _| {
            if matches!(res, -1 | -13) {
                code.set(PERMISSION);
            }
            failed.fail();
        })
        .register();
    let check = pipe.clone();
    let input = pipe.clone();
    let graph = registry.graph.clone();
    let received = Cell::new(false);
    let listener = stream
        .add_listener_local()
        .param_changed(move |_, kind, param| {
            if kind != ParamType::Format {
                return;
            }
            let mut format = AudioInfoRaw::new();
            if param.is_none_or(|p| format.parse(p).is_err())
                || format.format() != AudioFormat::F32LE
                || format.channels() != 2
                || format.rate() != 48_000
            {
                check.fail();
            }
        })
        .process(move |stream| {
            // Removal and process callbacks can share a single loop iteration.
            if graph.borrow().lost {
                return input.fail();
            }
            let Some(buffer) = stream.dequeue_buffer() else {
                return;
            };
            // spa_meta_header.flags starts with DISCONT (1), CORRUPTED (2).
            if let Some(bytes) = buffer
                .metadata(MetaType::Header)
                .and_then(|b| b.first_chunk::<4>())
            {
                let flags = u32::from_ne_bytes(*bytes);
                if flags & 2 != 0 || (received.get() && flags & 1 != 0) {
                    return input.fail();
                }
            }
            let [plane] = buffer.datas() else {
                return input.fail();
            };
            let Some(chunk) = plane.chunk() else {
                return input.fail();
            };
            if chunk.flags().contains(ChunkFlags::CORRUPTED) || !matches!(chunk.stride(), 0 | 8) {
                return input.fail();
            }
            let size = chunk.size() as usize;
            if size == 0 {
                return;
            }
            received.set(true);
            if chunk.flags().contains(ChunkFlags::EMPTY) {
                return input.silence(size);
            }
            let offset = chunk.offset() as usize;
            let Some(bytes) = plane
                .data()
                .and_then(|b| b.get(offset..offset.saturating_add(size)))
            else {
                return input.fail();
            };
            input.push(bytes, 48_000, 2);
        })
        .register();
    if state.stop.load(Acquire) {
        return Err(INTERRUPTED.into());
    }
    stream
        .connect(Connect {
            flags: StreamFlags::AUTOCONNECT
                | StreamFlags::MAP_BUFFERS
                | StreamFlags::DONT_RECONNECT,
            params: &[&offer],
            ..Default::default()
        })
        .map_err(error)?;
    let start = Instant::now();
    while stream.state() != StreamState::Streaming {
        if state.stop.load(Acquire) {
            return Err(INTERRUPTED.into());
        }
        if pipe.failed.load(Acquire)
            || registry.graph.borrow().lost
            || matches!(
                stream.state(),
                StreamState::Error(_) | StreamState::Unconnected
            )
            || start.elapsed() >= Duration::from_secs(3)
        {
            return Err(failure.get().into());
        }
        registry
            .main
            .loop_()
            .iterate(Timeout::Finite(Duration::from_millis(10)))
            .map_err(error)?;
    }
    Ok(Monitor {
        _listener: listener,
        _errors: errors,
        stream,
        registry,
    })
}

impl super::Device for Monitor {
    fn pump(&mut self) -> Result<(), ()> {
        self.registry
            .main
            .loop_()
            .iterate(Timeout::None)
            .map_err(|_| ())?;
        if self.registry.graph.borrow().lost || self.stream.state() != StreamState::Streaming {
            return Err(());
        }
        Ok(())
    }
}
