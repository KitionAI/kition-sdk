#include "kition-media-videotoolbox/src/lib.rs.h"
#import <Foundation/Foundation.h>
#include <cstring>
#include <vector>

namespace kition_media {
Decoder::Decoder(CMVideoFormatDescriptionRef f, VTDecompressionSessionRef s, uint32_t w, uint32_t h)
    : format(f), session(s), width(w), height(h) {}

Decoder::~Decoder() {
    VTDecompressionSessionInvalidate(session);
    CFRelease(session);
    CFRelease(format);
}

std::unique_ptr<Decoder> open_av1(uint32_t width, uint32_t height, uint32_t output_width, uint32_t output_height, bool full_range, rust::Slice<const uint8_t> config) {
    @autoreleasepool {
        if (!width || !height || width > 16384 || height > 16384 || !output_width || !output_height ||
            output_width > width || output_height > height || (output_width % 2) || (output_height % 2) ||
            !VTIsHardwareDecodeSupported(kCMVideoCodecType_AV1)) return {};
        NSData *record = [NSData dataWithBytes:config.data() length:config.size()];
        NSDictionary *extensions = @{(__bridge NSString *)kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms: @{@"av1C": record}};
        CMVideoFormatDescriptionRef format = nullptr;
        if (CMVideoFormatDescriptionCreate(nullptr, kCMVideoCodecType_AV1, width, height, (__bridge CFDictionaryRef)extensions, &format)) return {};
        NSDictionary *spec = @{(__bridge NSString *)kVTVideoDecoderSpecification_RequireHardwareAcceleratedVideoDecoder: @YES};
        OSType pixel_format = full_range ? kCVPixelFormatType_420YpCbCr8BiPlanarFullRange : kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange;
        NSDictionary *attrs = @{(__bridge NSString *)kCVPixelBufferPixelFormatTypeKey: @(pixel_format),
                                (__bridge NSString *)kCVPixelBufferWidthKey: @(output_width),
                                (__bridge NSString *)kCVPixelBufferHeightKey: @(output_height)};
        VTDecompressionSessionRef session = nullptr;
        if (VTDecompressionSessionCreate(nullptr, format, (__bridge CFDictionaryRef)spec, (__bridge CFDictionaryRef)attrs, nullptr, &session)) {
            CFRelease(format);
            return {};
        }
        return std::make_unique<Decoder>(format, session, output_width, output_height);
    }
}

struct Output {
    OSStatus status = 0;
    CVPixelBufferRef image = nullptr;
    ~Output() { if (image) CVPixelBufferRelease(image); }
};

static bool copy_planes(CVPixelBufferRef image, uint32_t width, uint32_t height, Planes& planes) {
    if (!image || CVPixelBufferGetPlaneCount(image) != 2 ||
        CVPixelBufferGetWidthOfPlane(image, 0) != width || CVPixelBufferGetHeightOfPlane(image, 0) != height ||
        CVPixelBufferGetWidthOfPlane(image, 1) != width / 2 || CVPixelBufferGetHeightOfPlane(image, 1) != height / 2 ||
        CVPixelBufferGetBytesPerRowOfPlane(image, 0) < width || CVPixelBufferGetBytesPerRowOfPlane(image, 1) < width ||
        CVPixelBufferLockBaseAddress(image, kCVPixelBufferLock_ReadOnly)) return false;
    const auto y = static_cast<uint8_t *>(CVPixelBufferGetBaseAddressOfPlane(image, 0));
    const auto uv = static_cast<uint8_t *>(CVPixelBufferGetBaseAddressOfPlane(image, 1));
    if (y && uv) {
        planes = plane_storage(width, height);
        for (size_t r = 0; r < height; ++r)
            memcpy(planes.y.data() + r * width, y + r * CVPixelBufferGetBytesPerRowOfPlane(image, 0), width);
        for (size_t r = 0; r < height / 2; ++r) {
            const auto row = uv + r * CVPixelBufferGetBytesPerRowOfPlane(image, 1);
            for (size_t c = 0; c < width / 2; ++c) {
                planes.cb[r * (width / 2) + c] = row[2 * c];
                planes.cr[r * (width / 2) + c] = row[2 * c + 1];
            }
        }
    }
    CVPixelBufferUnlockBaseAddress(image, kCVPixelBufferLock_ReadOnly);
    return y && uv;
}

bool Decoder::decode(rust::Slice<const uint8_t> bytes, rust::Slice<const Packet> packets, rust::Vec<Planes>& frames) {
    // The input bytes and the per-sample callback slots stay alive through the final drain,
    // including on a failed submission. Each callback owns one slot.
    std::vector<Output> output(packets.size());
    bool success = true;
    for (size_t i = 0; i < packets.size(); ++i) {
        const auto& p = packets[i];
        if (p.offset > bytes.size() || p.size > bytes.size() - p.offset || !p.size) { success = false; break; }
        CMBlockBufferRef block = nullptr;
        if (CMBlockBufferCreateWithMemoryBlock(nullptr, nullptr, p.size, nullptr, nullptr, 0, p.size, 0, &block)) {
            success = false;
            break;
        }
        if (CMBlockBufferReplaceDataBytes(bytes.data() + p.offset, block, 0, p.size)) {
            CFRelease(block);
            success = false;
            break;
        }
        CMSampleBufferRef sample = nullptr;
        const size_t size = p.size;
        OSStatus status = CMSampleBufferCreateReady(nullptr, block, format, 1, 0, nullptr, 1, &size, &sample);
        CFRelease(block);
        if (status) { success = false; break; }
        Output *slot = &output[i];
        auto flags = kVTDecodeFrame_EnableAsynchronousDecompression | (p.wanted ? 0 : kVTDecodeFrame_DoNotOutputFrame);
        status = VTDecompressionSessionDecodeFrameWithOutputHandler(session, sample, flags, nullptr,
            ^(OSStatus result, VTDecodeInfoFlags, CVImageBufferRef image, CMTime, CMTime) {
                slot->status = result;
                if (image) slot->image = CVPixelBufferRetain(image);
            });
        CFRelease(sample);
        if (status) { success = false; break; }
    }
    if (VTDecompressionSessionWaitForAsynchronousFrames(session)) {
        VTDecompressionSessionInvalidate(session);
        return false;
    }
    if (!success) return false;
    for (size_t i = 0; i < packets.size(); ++i) {
        if (output[i].status) return false;
        if (packets[i].wanted) {
            Planes planes;
            if (!copy_planes(output[i].image, width, height, planes)) return false;
            frames.push_back(std::move(planes));
        }
    }
    return true;
}
}
