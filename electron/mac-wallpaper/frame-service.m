#include <node_api.h>
#import <AppKit/AppKit.h>
#include <CoreFoundation/CoreFoundation.h>
#include <IOSurface/IOSurface.h>
#include <dispatch/dispatch.h>
#include <stdint.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <xpc/xpc.h>

static const char service[] = "com.afterglow.dev.wallpaper-frames";
static dispatch_queue_t queue;
static xpc_connection_t listener;
static xpc_object_t latest;
static uint64_t sequence;
static atomic_bool display_asleep;

struct peer_state {
    xpc_object_t pending;
    uint64_t after;
    xpc_connection_t peer;
    struct peer_state *next;
};
static struct peer_state *peers;

static void answer(struct peer_state *state) {
    if (!latest || !state->pending || state->after == sequence) return;
    xpc_dictionary_set_uint64(state->pending, "sequence", sequence);
    xpc_dictionary_set_value(state->pending, "surface", latest);
    xpc_connection_send_message(state->peer, state->pending);
    xpc_release(state->pending);
    state->pending = NULL;
}

static void attach(xpc_connection_t peer, const char *requirement) {
    if (xpc_connection_set_peer_code_signing_requirement(peer, requirement) != 0) {
        xpc_connection_cancel(peer);
        return;
    }
    struct peer_state *state = calloc(1, sizeof(*state));
    if (!state) { xpc_connection_cancel(peer); return; }
    state->peer = xpc_retain(peer);
    state->next = peers;
    peers = state;
    xpc_connection_set_target_queue(peer, queue);
    xpc_connection_set_event_handler(peer, ^(xpc_object_t event) {
        if (xpc_get_type(event) == XPC_TYPE_ERROR) {
            if (event != XPC_ERROR_CONNECTION_INVALID) return;
            struct peer_state **item = &peers;
            while (*item && *item != state) item = &(*item)->next;
            if (*item) *item = state->next;
            if (state->pending) xpc_release(state->pending);
            xpc_release(state->peer);
            free(state);
            return;
        }
        if (xpc_get_type(event) != XPC_TYPE_DICTIONARY || xpc_connection_get_euid(peer) != geteuid()) return;
        if (state->pending) xpc_release(state->pending);
        state->pending = xpc_dictionary_create_reply(event);
        state->after = xpc_dictionary_get_uint64(event, "after");
        answer(state);
    });
    xpc_connection_resume(peer);
}

static napi_value publish(napi_env env, napi_callback_info callback) {
    size_t argc = 1, bytes = 0;
    napi_value handle, result;
    void *data;
    IOSurfaceRef surface;
    if (napi_get_cb_info(env, callback, &argc, &handle, NULL, NULL) != napi_ok ||
        argc != 1 || napi_get_buffer_info(env, handle, &data, &bytes) != napi_ok ||
        bytes != sizeof(surface)) {
        napi_throw_error(env, NULL, "Invalid IOSurface handle");
        return NULL;
    }
    memcpy(&surface, data, bytes);
    xpc_object_t frame = IOSurfaceCreateXPCObject(surface);
    dispatch_async(queue, ^{
        if (latest) xpc_release(latest);
        latest = frame;
        sequence++;
        for (struct peer_state *state = peers; state; state = state->next) answer(state);
    });
    napi_get_undefined(env, &result);
    return result;
}

static napi_value displayIsAsleep(napi_env env, napi_callback_info callback) {
    napi_value result;
    napi_get_boolean(env, atomic_load(&display_asleep), &result);
    return result;
}

NAPI_MODULE_INIT() {
    const char *requirement = getenv("AFTERGLOW_WALLPAPER_PEER_REQUIREMENT");
    if (!requirement || !*requirement) {
        napi_throw_error(env, NULL, "Missing wallpaper extension signing requirement");
        return NULL;
    }
    queue = dispatch_queue_create(service, DISPATCH_QUEUE_SERIAL);
    listener = xpc_connection_create_mach_service(service, queue, XPC_CONNECTION_MACH_SERVICE_LISTENER);
    if (!listener) {
        napi_throw_error(env, NULL, "Could not create frame service");
        return NULL;
    }
    xpc_connection_set_event_handler(listener, ^(xpc_object_t event) {
        if (xpc_get_type(event) == XPC_TYPE_CONNECTION) attach((xpc_connection_t)event, requirement);
    });
    xpc_connection_resume(listener);
    NSNotificationCenter *workspace = NSWorkspace.sharedWorkspace.notificationCenter;
    [workspace addObserverForName:NSWorkspaceScreensDidSleepNotification object:nil queue:nil
        usingBlock:^(NSNotification *notification) { atomic_store(&display_asleep, true); }];
    [workspace addObserverForName:NSWorkspaceScreensDidWakeNotification object:nil queue:nil
        usingBlock:^(NSNotification *notification) { atomic_store(&display_asleep, false); }];
    napi_value fn;
    napi_create_function(env, "publish", NAPI_AUTO_LENGTH, publish, NULL, &fn);
    napi_set_named_property(env, exports, "publish", fn);
    napi_create_function(env, "displayIsAsleep", NAPI_AUTO_LENGTH, displayIsAsleep, NULL, &fn);
    napi_set_named_property(env, exports, "displayIsAsleep", fn);
    return exports;
}
