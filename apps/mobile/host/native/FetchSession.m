#import <Foundation/Foundation.h>
#include <stdbool.h>

extern bool lulu_fetch_receive_head(int64_t request, const char *json);
extern bool lulu_fetch_receive_data(int64_t request, const uint8_t *bytes, size_t length);
extern void lulu_fetch_complete(int64_t request);
extern void lulu_fetch_failure(int64_t request, bool receivedHead, const char *json);

@interface LuluFetchSession : NSObject <NSURLSessionDataDelegate>
@property(nonatomic) int64_t request;
@property(nonatomic) BOOL receivedHead;
@end

static NSDictionary *ErrorRecord(NSError *error) {
    NSString *code = [NSString stringWithFormat:@"%@:%ld", error.domain, (long)error.code];
    NSError *underlying = error.userInfo[NSUnderlyingErrorKey];
    return @{
        @"code": code, @"reason": error.localizedDescription,
        @"cause": underlying ? ErrorRecord(underlying) : NSNull.null,
    };
}

static void ReportError(int64_t request, BOOL receivedHead, NSError *error) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:ErrorRecord(error) options:0 error:NULL];
    NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    lulu_fetch_failure(request, receivedHead, json.UTF8String);
}

@implementation LuluFetchSession

// Redirect permissions and credential stripping run before each new task in Rust.
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task
    willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request
    completionHandler:(void (^)(NSURLRequest *))completion {
    completion(nil);
}

- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task
    didReceiveResponse:(NSURLResponse *)response
    completionHandler:(void (^)(NSURLSessionResponseDisposition))completion {
    if (![response isKindOfClass:NSHTTPURLResponse.class]) {
        ReportError(self.request, NO, [NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorBadServerResponse
            userInfo:@{NSLocalizedDescriptionKey: @"NSURLSession returned a non-HTTP response"}]);
        completion(NSURLSessionResponseCancel);
        return;
    }
    NSHTTPURLResponse *http = (NSHTTPURLResponse *)response;
    NSMutableArray *headers = [NSMutableArray array];
    [http.allHeaderFields enumerateKeysAndObjectsUsingBlock:^(id name, id value, BOOL *stop) {
        [headers addObject:@[[name description], [value description]]];
    }];
    NSError *error = nil;
    NSData *head = [NSJSONSerialization dataWithJSONObject:@{
        @"status": @(http.statusCode), @"url": http.URL.absoluteString, @"headers": headers,
    } options:0 error:&error];
    if (error) {
        ReportError(self.request, NO, error);
        completion(NSURLSessionResponseCancel);
        return;
    }
    NSString *json = [[NSString alloc] initWithData:head encoding:NSUTF8StringEncoding];
    self.receivedHead = lulu_fetch_receive_head(self.request, json.UTF8String);
    completion(self.receivedHead ? NSURLSessionResponseAllow : NSURLSessionResponseCancel);
}

- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveData:(NSData *)data {
    // Stop further network reads while the response can be stalled in the bounded queue.
    [task suspend];
    const uint8_t *bytes = data.bytes;
    for (NSUInteger offset = 0; offset < data.length;) {
        NSUInteger size = MIN((NSUInteger)64 * 1024, data.length - offset);
        if (!lulu_fetch_receive_data(self.request, bytes + offset, size)) {
            [task cancel];
            return;
        }
        offset += size;
    }
    [task resume];
}

- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
    if (error) {
        ReportError(self.request, self.receivedHead, error);
    } else {
        lulu_fetch_complete(self.request);
    }
    [session finishTasksAndInvalidate];
}

@end

void *lulu_fetch_start(int64_t id, const char *method, const char *url, const char *headers,
                       const uint8_t *body, size_t length) {
    @autoreleasepool {
        NSURL *target = [NSURL URLWithString:@(url)];
        NSData *headerData = [NSData dataWithBytes:headers length:strlen(headers)];
        NSArray *pairs = [NSJSONSerialization JSONObjectWithData:headerData options:0 error:NULL];
        if (!target || !pairs) return NULL;
        NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:target];
        request.HTTPMethod = @(method);
        for (NSArray *pair in pairs) {
            [request addValue:pair[1] forHTTPHeaderField:pair[0]];
        }
        if (body) request.HTTPBody = [NSData dataWithBytes:body length:length];
        LuluFetchSession *delegate = [LuluFetchSession new];
        delegate.request = id;
        NSURLSession *session = [NSURLSession sessionWithConfiguration:NSURLSessionConfiguration.defaultSessionConfiguration
                                                              delegate:delegate delegateQueue:nil];
        NSURLSessionDataTask *task = [session dataTaskWithRequest:request];
        [task resume];
        return (__bridge_retained void *)task;
    }
}

void lulu_fetch_stop(void *task) {
    [(__bridge NSURLSessionTask *)task cancel];
}

void lulu_fetch_release(void *task) {
    CFRelease(task);
}
