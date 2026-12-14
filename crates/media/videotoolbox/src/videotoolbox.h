#pragma once
#include "rust/cxx.h"
#include <memory>
#include <VideoToolbox/VideoToolbox.h>

namespace kition_media {
struct Packet;
struct Planes;

class Decoder {
public:
    Decoder(CMVideoFormatDescriptionRef format, VTDecompressionSessionRef session, uint32_t width, uint32_t height);
    ~Decoder();
    bool decode(rust::Slice<const uint8_t> bytes, rust::Slice<const Packet> packets, rust::Vec<Planes>& frames);
private:
    CMVideoFormatDescriptionRef format;
    VTDecompressionSessionRef session;
    uint32_t width;
    uint32_t height;
};

std::unique_ptr<Decoder> open_av1(uint32_t width, uint32_t height, uint32_t output_width, uint32_t output_height, bool full_range, rust::Slice<const uint8_t> config);
}
