// clipboard-helper-darwin.m - Persistent clipboard reader for macOS
// Reads commands from stdin, outputs JSON + marker to stdout.
// Protocol: identical to Windows PowerShell clipboard reader.
//
// Build: cc -framework AppKit -framework Foundation -O2 -o clipboard-helper-darwin clipboard-helper-darwin.m
// Usage: echo READ | ./clipboard-helper-darwin
//        echo MARK | ./clipboard-helper-darwin

#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>

static const char *MARKER = "<<<CCC_CB_DONE>>>";

static NSData *PNGDataFromImage(NSImage *image) {
    if (!image) return nil;

    CGImageRef cgImage = [image CGImageForProposedRect:NULL context:nil hints:nil];
    if (!cgImage) return nil;

    NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithCGImage:cgImage];
    return [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
}

/// The paths of all copied files. Nil: something else was copied.
static NSArray<NSString *> *CopiedFiles(NSPasteboard *pb) {
    NSMutableArray<NSString *> *paths = nil;
    for (NSPasteboardItem *item in pb.pasteboardItems) {
        NSString *address = [item stringForType:NSPasteboardTypeFileURL];
        if (!address) continue;
        if (!paths) paths = [NSMutableArray new];
        // Finder names a file by its number.
        NSString *path = [NSURL URLWithString:address].filePathURL.path;
        if (path) [paths addObject:path];
    }
    return paths;
}

static NSData *PNGDataFromPasteboard(NSPasteboard *pb) {
    NSArray<NSString *> *files = CopiedFiles(pb);
    // The same as IMAGE_FILE_EXTENSIONS in src/clipboard-server.ts. The server reads such a file itself.
    NSSet *pictures = [NSSet setWithArray:@[@"png", @"jpg", @"jpeg", @"gif", @"bmp", @"webp", @"avif", @"tif", @"tiff"]];
    for (NSString *path in files) {
        if ([pictures containsObject:path.pathExtension.lowercaseString] && [NSFileManager.defaultManager isReadableFileAtPath:path]) return nil;
    }
    NSData *png = [pb dataForType:NSPasteboardTypePNG];
    if (png.length > 0) return png;
    // What else comes with a file can be its icon.
    if (files) return nil;

    NSData *tiff = [pb dataForType:NSPasteboardTypeTIFF];
    if (tiff.length > 0) {
        NSData *converted = PNGDataFromImage([[NSImage alloc] initWithData:tiff]);
        if (converted.length > 0) return converted;
    }

    for (NSPasteboardType type in [pb types]) {
        NSData *data = [pb dataForType:type];
        if (data.length == 0) continue;

        NSImage *image = [[NSImage alloc] initWithData:data];
        NSData *converted = PNGDataFromImage(image);
        if (converted.length > 0) return converted;
    }

    return nil;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        // Disable buffering for real-time output
        setvbuf(stdout, NULL, _IONBF, 0);

        char buf[256];
        while (fgets(buf, sizeof(buf), stdin)) {
            @autoreleasepool {
                NSPasteboard *pb = [NSPasteboard generalPasteboard];
                NSString *command = [[[NSString alloc] initWithUTF8String:buf]
                    stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
                NSMutableDictionary *result = [NSMutableDictionary new];
                NSMutableArray *targets = [NSMutableArray new];

                result[@"changeCount"] = @([pb changeCount]);

                if ([command isEqualToString:@"MARK"]) {
                    NSData *json = [NSJSONSerialization dataWithJSONObject:result
                                                                   options:0
                                                                     error:nil];
                    if (json) {
                        NSString *jsonStr = [[NSString alloc] initWithData:json
                                                                 encoding:NSUTF8StringEncoding];
                        printf("%s\n%s\n", jsonStr.UTF8String, MARKER);
                    } else {
                        printf("{\"changeCount\":0}\n%s\n", MARKER);
                    }
                    continue;
                }

                // Normalize common image pasteboard payloads to PNG for Codex.
                NSData *png = PNGDataFromPasteboard(pb);
                if (png.length > 0) {
                    [targets addObject:@"image/png"];
                    result[@"imagePng"] = [png base64EncodedStringWithOptions:0];
                } else {
                    result[@"files"] = CopiedFiles(pb) ?: @[];
                }

                // Read text
                NSString *text = [pb stringForType:NSPasteboardTypeString];
                if (text) {
                    [targets addObject:@"text/plain"];
                    result[@"text"] = text;
                }

                result[@"targets"] = targets;

                NSData *json = [NSJSONSerialization dataWithJSONObject:result
                                                               options:0
                                                                 error:nil];
                if (json) {
                    NSString *jsonStr = [[NSString alloc] initWithData:json
                                                             encoding:NSUTF8StringEncoding];
                    printf("%s\n%s\n", jsonStr.UTF8String, MARKER);
                } else {
                    printf("{\"targets\":[]}\n%s\n", MARKER);
                }
            }
        }
    }
    return 0;
}
