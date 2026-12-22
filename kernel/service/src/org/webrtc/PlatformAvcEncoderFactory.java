// WebRTC's Android MediaCodec adapter is package-private. Keep that dependency
// here so a WebRTC upgrade can be checked against a single small adapter.
package org.webrtc;

import android.media.MediaCodecInfo;
import android.media.MediaCodecList;
import android.media.MediaFormat;

/** Use Android's software AVC implementation only if hardware H.264 is absent. */
public final class PlatformAvcEncoderFactory implements VideoEncoderFactory {
    private final String name;
    private final int format;

    private PlatformAvcEncoderFactory(String name, int format) {
        this.name = name;
        this.format = format;
    }

    public static VideoEncoderFactory preferHardware(EglBase.Context context) {
        VideoEncoderFactory hardware = new HardwareVideoEncoderFactory(context, false, false);
        for (VideoCodecInfo codec : hardware.getSupportedCodecs()) {
            if ("H264".equals(codec.name)) return hardware;
        }
        for (MediaCodecInfo info : new MediaCodecList(MediaCodecList.REGULAR_CODECS).getCodecInfos()) {
            if (!info.isEncoder() || !info.isSoftwareOnly() || info.isAlias()
                    || !MediaCodecUtils.codecSupportsType(info, VideoCodecMimeType.H264)) continue;
            MediaCodecInfo.CodecCapabilities caps = info.getCapabilitiesForType(MediaFormat.MIMETYPE_VIDEO_AVC);
            Integer format = MediaCodecUtils.selectColorFormat(MediaCodecUtils.ENCODER_COLOR_FORMATS, caps);
            if (format != null) return new PlatformAvcEncoderFactory(info.getName(), format);
        }
        return hardware;
    }

    @Override public VideoCodecInfo[] getSupportedCodecs() {
        return new VideoCodecInfo[] { H264Utils.DEFAULT_H264_BASELINE_PROFILE_CODEC };
    }

    @Override public VideoEncoder createEncoder(VideoCodecInfo codec) {
        if (!"H264".equals(codec.name) || !H264Utils.isSameH264Profile(
                codec.params, H264Utils.getDefaultH264Params(false))) return null;
        // Byte-buffer mode accepts I420 from WebRTC, including converted screen textures.
        return new HardwareVideoEncoder(new MediaCodecWrapperFactoryImpl(), name, VideoCodecMimeType.H264,
                null, format, codec.params, 2, 0, new BaseBitrateAdjuster(), null);
    }
}
