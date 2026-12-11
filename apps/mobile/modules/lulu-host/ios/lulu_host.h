#ifndef LULU_HOST_H
#define LULU_HOST_H

#include <stdint.h>

// Each result is an owned UTF-8 JSON string. Call lulu_host_free_response once.
char * _Nonnull lulu_host_start(const char * _Nonnull application_support,
                               const char * _Nonnull bundle_path);
char * _Nonnull lulu_host_request(const char * _Nonnull command);
char * _Nonnull lulu_host_close(void);
char * _Nonnull lulu_host_set_phase(int32_t phase);
void lulu_host_install_schedule(void);
#ifdef __OBJC__
@class UNNotificationResponse;
void lulu_schedule_handle_notification_response(UNNotificationResponse * _Nullable response);
#endif
void * _Nullable lulu_device_camera_view_create(void);
void lulu_device_camera_view_release(void * _Nonnull view);
char * _Nullable lulu_host_device_camera_poll(void * _Nonnull view, const char * _Nonnull session_id,
    uintptr_t * _Nonnull previous_session, uint64_t * _Nonnull previous_sample);
void * _Nullable lulu_camera_view_create(void);
void lulu_camera_view_release(void * _Nonnull view);
char * _Nullable lulu_host_xiaomi_camera_poll(void * _Nonnull view, const char * _Nonnull session_id,
    uintptr_t * _Nonnull previous_session);
void lulu_host_free_response(char * _Nonnull response);

#endif
