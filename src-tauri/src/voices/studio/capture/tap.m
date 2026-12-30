// All HAL calls except the IOProc are made on the owning worker. The private
// aggregate has only a tap, never physical input channels or a default route.
#import <CoreAudio/CoreAudio.h>
#import <CoreAudio/CATapDescription.h>
#import <CoreAudio/AudioHardwareTapping.h>
#import <Foundation/Foundation.h>
#include <stdatomic.h>

typedef void (*ListFn)(void *, const char *, const char *);
typedef void (*PushFn)(void *, const float *, size_t, unsigned, unsigned);
typedef struct {
    AudioObjectID output, stream, tap, aggregate;
    AudioDeviceIOProcID proc;
    void *pipe;
    PushFn push;
    unsigned channels, rate;
    bool playing, timed;
    double next;
    atomic_bool failed;
} Tap;

static bool readProp(AudioObjectID id_, UInt32 key, UInt32 scope, void *value, UInt32 size) {
    AudioObjectPropertyAddress a = {key, scope, kAudioObjectPropertyElementMain};
    UInt32 n = size;
    return AudioObjectGetPropertyData(id_, &a, 0, NULL, &n, value) == 0 && n == size;
}
#define READ(obj, key, out) readProp(obj, key, kAudioObjectPropertyScopeGlobal, &(out), sizeof(out))

static NSArray<NSNumber *> *objects(AudioObjectID obj, UInt32 key, UInt32 scope) {
    AudioObjectPropertyAddress a = {key, scope, kAudioObjectPropertyElementMain};
    UInt32 n = 0;
    if (AudioObjectGetPropertyDataSize(obj, &a, 0, NULL, &n) || !n || n > 65536) return @[];
    NSMutableData *storage = [NSMutableData dataWithLength:n];
    AudioObjectID *ids = storage.mutableBytes;
    if (!readProp(obj, key, scope, ids, n)) return @[];
    NSMutableArray *result = [NSMutableArray array];
    for (UInt32 i = 0; i < n / sizeof(*ids); ++i) [result addObject:@(ids[i])];
    return result;
}

static NSString *stringProp(AudioObjectID obj, UInt32 key) {
    CFStringRef s = NULL;
    if (!READ(obj, key, s)) return nil;
    return CFBridgingRelease(s);
}

static NSString *outputs(ListFn list, void *ctx, NSString *wanted, Tap *tap, NSInteger *index) {
    AudioObjectID preferred = 0;
    READ(kAudioObjectSystemObject, kAudioHardwarePropertyDefaultOutputDevice, preferred);
    NSArray *devices = objects(kAudioObjectSystemObject, kAudioHardwarePropertyDevices, kAudioObjectPropertyScopeGlobal);
    for (int pass = 0; pass < 2; pass++) {
        for (NSNumber *number in devices) {
            AudioObjectID device = number.unsignedIntValue;
            if ((device != preferred) != pass) continue;
            UInt32 alive = 0;
            if (!READ(device, kAudioDevicePropertyDeviceIsAlive, alive) || !alive) continue;
            NSArray *streams = objects(device, kAudioDevicePropertyStreams, kAudioDevicePropertyScopeOutput);
            if (!streams.count) continue;
            NSString *uid = stringProp(device, kAudioDevicePropertyDeviceUID);
            NSString *name = stringProp(device, kAudioObjectPropertyName);
            if (!uid.length || !name.length) continue;
            for (NSUInteger i = 0; i < streams.count; ++i) {
                AudioObjectID stream = [streams[i] unsignedIntValue];
                NSString *key = [NSString stringWithFormat:@"%u:%u:%@", device, stream, uid];
                if (list) {
                    NSString *label = streams.count == 1 ? name : [NSString stringWithFormat:@"%@ · %lu", name, (unsigned long)i+1];
                    list(ctx, key.UTF8String, label.UTF8String);
                } else if ([key isEqualToString:wanted]) {
                    tap->output = device;
                    tap->stream = stream;
                    *index = (NSInteger)i;
                    return uid;
                }
            }
        }
    }
    return nil;
}

// Device properties only. CPAL's input capability probe creates an AudioUnit.
void tt_inputs(ListFn list, void *ctx) {
    @autoreleasepool {
        AudioObjectID preferred = 0;
        READ(kAudioObjectSystemObject, kAudioHardwarePropertyDefaultInputDevice, preferred);
        for (NSNumber *number in objects(kAudioObjectSystemObject, kAudioHardwarePropertyDevices, kAudioObjectPropertyScopeGlobal)) {
            AudioObjectID device = number.unsignedIntValue;
            UInt32 alive = 0;
            if (!READ(device, kAudioDevicePropertyDeviceIsAlive, alive) || !alive) continue;
            if (!objects(device, kAudioDevicePropertyStreams, kAudioDevicePropertyScopeInput).count) continue;
            NSString *uid = stringProp(device, kAudioDevicePropertyDeviceUID);
            NSString *name = stringProp(device, kAudioObjectPropertyName);
            if (!uid.length || !name.length) continue;
            if (device == preferred) list(ctx, "default", name.UTF8String);
            NSString *key = [@"device:" stringByAppendingString:uid];
            list(ctx, key.UTF8String, name.UTF8String);
        }
    }
}

int tt_outputs(ListFn list, void *ctx) {
    @autoreleasepool {
        if (@available(macOS 14.2, *)) {
            outputs(list, ctx, nil, NULL, NULL);
            return 0;
        }
        return 1;
    }
}

static OSStatus receive(AudioObjectID device, const AudioTimeStamp *now, const AudioBufferList *in,
                        const AudioTimeStamp *time, AudioBufferList *out, const AudioTimeStamp *when, void *ctx) {
    Tap *t = ctx;
    (void)device; (void)now; (void)out; (void)when;
    if (atomic_load(&t->failed)) return noErr;
    if (!in || !in->mNumberBuffers) return noErr;
    const AudioBuffer *b = in->mBuffers;
    unsigned ch = t->channels;
    if (!b->mDataByteSize) return noErr;
    if (!b->mNumberChannels || b->mDataByteSize % (sizeof(float)*b->mNumberChannels)) goto gap;
    unsigned frames = b->mDataByteSize / sizeof(float) / b->mNumberChannels;
    if (time && (time->mFlags & kAudioTimeStampSampleTimeValid)) {
        if (t->timed && time->mSampleTime != t->next) goto gap;
        t->timed = true;
        t->next = time->mSampleTime + frames;
    }
    if (in->mNumberBuffers == 1 && b->mNumberChannels == ch && b->mData) {
        t->push(t->pipe, b->mData, frames * ch, t->rate, ch);
        return noErr;
    }
    if (in->mNumberBuffers != ch) goto gap;
    for (unsigned c = 0; c < ch; c++) {
        if (!b[c].mData || b[c].mNumberChannels != 1 || b[c].mDataByteSize != frames*sizeof(float)) goto gap;
    }
    float scratch[1024];
    for (unsigned i = 0; i < frames;) {
        unsigned n = MIN(frames-i, 1024/ch);
        for (unsigned c = 0; c < ch; c++)
            for (unsigned j = 0; j < n; j++)
                scratch[j*ch+c] = ((float *)b[c].mData)[i+j];
        t->push(t->pipe, scratch, n * ch, t->rate, ch);
        i += n;
    }
    return noErr;
gap:
    atomic_store(&t->failed, true);
    return noErr;
}

void tt_close(Tap *t) {
    if (!t) return;
    if (t->playing) AudioDeviceStop(t->aggregate, t->proc);
    if (t->proc) AudioDeviceDestroyIOProcID(t->aggregate, t->proc);
    if (t->aggregate) AudioHardwareDestroyAggregateDevice(t->aggregate);
    if (@available(macOS 14.2, *)) {
        if (t->tap) AudioHardwareDestroyProcessTap(t->tap);
    }
    free(t);
}

static int statusCode(OSStatus status) {
    return status == kAudioDevicePermissionsError || status == 'perm' || status == -54 ? 2 : 3;
}

static bool validFormat(Tap *t, AudioStreamBasicDescription *f) {
    return f->mFormatID == kAudioFormatLinearPCM && (f->mFormatFlags & kAudioFormatFlagIsFloat)
        && f->mBitsPerChannel == 32 && f->mChannelsPerFrame == t->channels && f->mSampleRate == t->rate;
}

int tt_prepare(const char *source, void *pipe, PushFn push, Tap **result) {
    @autoreleasepool {
        if (@available(macOS 14.2, *)) {
            Tap *t = calloc(1, sizeof(Tap));
            if (!t) return 3;
            *result = t; // caller always destroys partial state
            atomic_init(&t->failed, false);
            t->pipe = pipe;
            t->push = push;
            NSInteger index = 0;
            NSString *uid = outputs(NULL, NULL, [NSString stringWithUTF8String:source], t, &index);
            if (!uid) return 3;
            CATapDescription *desc = [[CATapDescription alloc] initExcludingProcesses:@[] andDeviceUID:uid withStream:index];
            if (!desc) return 1;
            desc.privateTap = YES;
            desc.muteBehavior = CATapUnmuted;
            OSStatus status = AudioHardwareCreateProcessTap(desc, &t->tap);
            if (status) return statusCode(status);
            NSString *tapUID = stringProp(t->tap, kAudioTapPropertyUID);
            AudioStreamBasicDescription format = {0};
            if (!tapUID.length || !READ(t->tap, kAudioTapPropertyFormat, format)) return 3;
            if (!(format.mSampleRate >= 8000 && format.mSampleRate <= 192000) ||
                !format.mChannelsPerFrame || format.mChannelsPerFrame > 32) return 1;
            t->rate = (unsigned)format.mSampleRate;
            t->channels = format.mChannelsPerFrame;
            if (!validFormat(t, &format)) return 1;
            NSDictionary *props = @{
                @kAudioAggregateDeviceNameKey: @"TaleTwill",
                @kAudioAggregateDeviceUIDKey: NSUUID.UUID.UUIDString,
                @kAudioAggregateDeviceIsPrivateKey: @YES,
                @kAudioAggregateDeviceTapAutoStartKey: @YES,
                @kAudioAggregateDeviceTapListKey: @[@{@kAudioSubTapUIDKey: tapUID}]
            };
            status = AudioHardwareCreateAggregateDevice((__bridge CFDictionaryRef)props, &t->aggregate);
            if (status) return statusCode(status);
            status = AudioDeviceCreateIOProcID(t->aggregate, receive, t, &t->proc);
            return status ? statusCode(status) : 0;
        }
        return 1;
    }
}

int tt_play(Tap *t) {
    OSStatus status = AudioDeviceStart(t->aggregate, t->proc);
    t->playing = !status;
    return status ? statusCode(status) : 0;
}

bool tt_alive(Tap *t) {
    UInt32 alive = 0;
    AudioStreamBasicDescription format = {0};
    return !atomic_load(&t->failed) && READ(t->output, kAudioDevicePropertyDeviceIsAlive, alive) && alive
        && READ(t->stream, kAudioStreamPropertyVirtualFormat, format)
        && format.mSampleRate == t->rate && format.mChannelsPerFrame == t->channels
        && READ(t->tap, kAudioTapPropertyFormat, format) && validFormat(t, &format);
}
