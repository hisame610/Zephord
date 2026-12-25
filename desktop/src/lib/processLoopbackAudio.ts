import { Channel } from "@tauri-apps/api/core";
import {
  checkProcessLoopbackSupport,
  isTauriWindows,
  startProcessLoopbackCapture,
  stopProcessLoopbackCapture,
  type ProcessLoopbackMode,
  type ProcessLoopbackPcmPayload,
  type ProcessLoopbackStartInfo,
} from "./tauriBridge";

function decodePcm16Stereo(payload: unknown): Int16Array | null {
  if (payload instanceof ArrayBuffer) {
    const sampleCount = (payload.byteLength >> 2) << 1;
    return sampleCount >= 2 ? new Int16Array(payload, 0, sampleCount) : null;
  }
  if (ArrayBuffer.isView(payload)) {
    const sampleCount = (payload.byteLength >> 2) << 1;
    if (sampleCount < 2) return null;
    if ((payload.byteOffset & 1) === 0) {
      return new Int16Array(payload.buffer, payload.byteOffset, sampleCount);
    }
    const copy = new Uint8Array(
      payload.buffer,
      payload.byteOffset,
      sampleCount * 2,
    ).slice();
    return new Int16Array(copy.buffer, 0, sampleCount);
  }
  if (Array.isArray(payload)) {
    if (payload.length < 4) return null;
    const bytes = Uint8Array.from(payload);
    const sampleCount = (bytes.byteLength >> 2) << 1;
    return sampleCount >= 2
      ? new Int16Array(bytes.buffer, 0, sampleCount)
      : null;
  }
  return null;
}

const WORKLET_MODULE_URL = "/worklets/pcm-loopback-processor.js";
const WORKLET_PROCESSOR_NAME = "pcm-loopback-processor";
const TARGET_SAMPLE_RATE = 48_000;
const WATCHDOG_INTERVAL_MS = 3_000;
const PACKET_STALL_PROBE_MS = 4_500;
const INT16_TO_FLOAT32_SCALE = 1 / 32_768;

export interface StartProcessLoopbackAudioOptions {
  mode?: ProcessLoopbackMode;
  targetPid?: number | null;
  onEnded?: (reason: string) => void;
}

export interface ProcessLoopbackAudioSession {
  audioTrack: MediaStreamTrack;
  startInfo: ProcessLoopbackStartInfo;
  stop: () => Promise<void>;
}

export async function startProcessLoopbackAudio(
  opts?: StartProcessLoopbackAudioOptions,
): Promise<ProcessLoopbackAudioSession> {
  if (!isTauriWindows()) {
    throw new Error(
      "Tính năng tách tiếng Zephord chỉ hỗ trợ trên ứng dụng Windows Desktop.",
    );
  }
  if (typeof AudioContext === "undefined") {
    throw new Error("Môi trường hiện tại không hỗ trợ Web Audio API.");
  }

  const mode: ProcessLoopbackMode = opts?.mode ?? "exclude_self";
  const targetPid: number | null = opts?.targetPid ?? null;

  let audioCtx: AudioContext | null = null;
  let workletNode: AudioWorkletNode | null = null;
  let destination: MediaStreamAudioDestinationNode | null = null;
  let audioTrack: MediaStreamTrack | null = null;
  let onPcm: Channel<ProcessLoopbackPcmPayload> | null = null;
  let watchdogTimer: number | null = null;
  let probingWatchdog = false;
  let deviceChangedSinceLastPacket = false;
  let lastPacketAt = Date.now();
  let stopped = false;
  let endNotified = false;
  let stopPromise: Promise<void> | null = null;

  const handleTrackEnded = () => {
    void triggerUnexpectedEnd("Luồng âm thanh chia sẻ màn hình đã kết thúc.");
  };

  const handleDeviceChange = () => {
    if (stopped) return;
    deviceChangedSinceLastPacket = true;
    void probeAudioHealth();
  };

  const stop = (): Promise<void> => {
    if (stopPromise) {
      return stopPromise;
    }
    stopped = true;

    stopPromise = (async () => {
      if (watchdogTimer !== null) {
        window.clearInterval(watchdogTimer);
        watchdogTimer = null;
      }
      if (
        typeof navigator !== "undefined" &&
        navigator.mediaDevices &&
        typeof navigator.mediaDevices.removeEventListener === "function"
      ) {
        navigator.mediaDevices.removeEventListener(
          "devicechange",
          handleDeviceChange,
        );
      }
      if (audioTrack) {
        audioTrack.removeEventListener("ended", handleTrackEnded);
      }
      if (onPcm) {
        onPcm.onmessage = () => {};
      }
      if (workletNode) {
        workletNode.onprocessorerror = null;
        try {
          workletNode.port.postMessage({ type: "stop" });
        } catch {
          // Ignore closed port
        }
        try {
          workletNode.port.close();
        } catch {
          // Ignore port close failure
        }
        try {
          workletNode.disconnect();
        } catch {
          // Ignore node disconnect failure
        }
      }
      if (destination) {
        try {
          destination.disconnect();
        } catch {
          // Ignore destination disconnect failure
        }
      }
      if (audioTrack) {
        try {
          audioTrack.stop();
        } catch {
          // Ignore track stop failure
        }
      }

      const ctxToClose = audioCtx;
      audioCtx = null;
      workletNode = null;
      destination = null;
      audioTrack = null;

      await Promise.all([
        stopProcessLoopbackCapture().catch(() => {}),
        ctxToClose && ctxToClose.state !== "closed"
          ? ctxToClose.close().catch(() => {})
          : Promise.resolve(),
      ]);
    })();

    return stopPromise;
  };

  const triggerUnexpectedEnd = async (reason: string): Promise<void> => {
    if (stopped || endNotified) return;
    endNotified = true;
    const onEnded = opts?.onEnded;
    await stop();
    onEnded?.(reason);
  };

  const probeAudioHealth = async (): Promise<void> => {
    if (stopped || probingWatchdog) return;
    probingWatchdog = true;
    try {
      if (
        !audioCtx ||
        audioCtx.state === "closed" ||
        !audioTrack ||
        audioTrack.readyState === "ended"
      ) {
        await triggerUnexpectedEnd(
          "Luồng xử lý âm thanh chia sẻ màn hình đã ngừng hoạt động.",
        );
        return;
      }

      const idleMs = Date.now() - lastPacketAt;
      if (!deviceChangedSinceLastPacket && idleMs < PACKET_STALL_PROBE_MS) {
        return;
      }

      const support = await checkProcessLoopbackSupport();
      if (stopped) return;

      if (!support.supported || !support.has_render_device) {
        await triggerUnexpectedEnd(
          support.reason ??
            "Thiết bị phát âm thanh đã bị rút hoặc ngắt kết nối.",
        );
        return;
      }

      // If output hardware changed and no PCM packets arrived afterwards, re-bind WASAPI stream once.
      if (
        deviceChangedSinceLastPacket &&
        Date.now() - lastPacketAt >= PACKET_STALL_PROBE_MS &&
        onPcm
      ) {
        deviceChangedSinceLastPacket = false;
        try {
          await startProcessLoopbackCapture(onPcm, { mode, targetPid });
          lastPacketAt = Date.now();
        } catch (err) {
          await triggerUnexpectedEnd(
            err instanceof Error
              ? err.message
              : "Thiết bị phát âm thanh đã thay đổi, đã dừng âm thanh chia sẻ.",
          );
        }
      }
    } finally {
      probingWatchdog = false;
    }
  };

  try {
    audioCtx = new AudioContext({
      sampleRate: TARGET_SAMPLE_RATE,
      latencyHint: "interactive",
    });

    if (!audioCtx.audioWorklet) {
      throw new Error("WebView hiện tại không hỗ trợ AudioWorklet.");
    }

    await audioCtx.audioWorklet.addModule(WORKLET_MODULE_URL);
    if (audioCtx.state === "suspended") {
      await audioCtx.resume();
    }

    const actualRate = audioCtx.sampleRate;
    const needsResample = actualRate !== TARGET_SAMPLE_RATE && actualRate > 0;
    const resampleStep = needsResample ? TARGET_SAMPLE_RATE / actualRate : 1;
    let resamplePhase = 0;
    let prevSampleL = 0;
    let prevSampleR = 0;

    const node = new AudioWorkletNode(audioCtx, WORKLET_PROCESSOR_NAME, {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: "explicit",
    });
    workletNode = node;
    node.onprocessorerror = () => {
      void triggerUnexpectedEnd("Bộ xử lý AudioWorklet gặp lỗi bất ngờ.");
    };

    destination = audioCtx.createMediaStreamDestination();
    destination.channelCount = 2;
    destination.channelCountMode = "explicit";
    node.connect(destination);

    const track = destination.stream.getAudioTracks()[0] ?? null;
    if (!track) {
      throw new Error("Không thể tạo MediaStreamTrack âm thanh từ AudioWorklet.");
    }
    if ("contentHint" in track) {
      track.contentHint = "music";
    }
    audioTrack = track;

    onPcm = new Channel<ProcessLoopbackPcmPayload>();
    onPcm.onmessage = (buf: ProcessLoopbackPcmPayload) => {
      if (stopped) return;
      const pcm16 = decodePcm16Stereo(buf);
      if (!pcm16) return;

      lastPacketAt = Date.now();
      deviceChangedSinceLastPacket = false;

      let floatStereo: Float32Array;
      if (!needsResample) {
        const sampleCount = pcm16.length;
        floatStereo = new Float32Array(sampleCount);
        for (let i = 0; i < sampleCount; i += 1) {
          floatStereo[i] = pcm16[i] * INT16_TO_FLOAT32_SCALE;
        }
      } else {
        const inFrames = pcm16.length >> 1;
        const maxOutFrames = Math.max(
          1,
          Math.ceil((inFrames - resamplePhase) / resampleStep) + 1,
        );
        const outBuf = new Float32Array(maxOutFrames * 2);
        let outIdx = 0;
        let p = resamplePhase;

        while (p < 0) {
          const frac = p + 1;
          const s1L = pcm16[0] * INT16_TO_FLOAT32_SCALE;
          const s1R = pcm16[1] * INT16_TO_FLOAT32_SCALE;
          outBuf[outIdx] = prevSampleL + (s1L - prevSampleL) * frac;
          outBuf[outIdx + 1] = prevSampleR + (s1R - prevSampleR) * frac;
          outIdx += 2;
          p += resampleStep;
        }

        while (p < inFrames - 1) {
          const idx = Math.floor(p);
          const frac = p - idx;
          const base = idx << 1;
          const s0L = pcm16[base] * INT16_TO_FLOAT32_SCALE;
          const s0R = pcm16[base + 1] * INT16_TO_FLOAT32_SCALE;
          const s1L = pcm16[base + 2] * INT16_TO_FLOAT32_SCALE;
          const s1R = pcm16[base + 3] * INT16_TO_FLOAT32_SCALE;
          outBuf[outIdx] = s0L + (s1L - s0L) * frac;
          outBuf[outIdx + 1] = s0R + (s1R - s0R) * frac;
          outIdx += 2;
          p += resampleStep;
        }

        const lastBase = (inFrames - 1) << 1;
        prevSampleL = pcm16[lastBase] * INT16_TO_FLOAT32_SCALE;
        prevSampleR = pcm16[lastBase + 1] * INT16_TO_FLOAT32_SCALE;
        resamplePhase = p - inFrames;

        if (outIdx < 2) return;
        floatStereo = outBuf.subarray(0, outIdx);
      }

      try {
        node.port.postMessage(floatStereo, [floatStereo.buffer]);
      } catch {
        void triggerUnexpectedEnd("Kênh truyền dữ liệu AudioWorklet đã đóng.");
      }
    };

    const startInfo = await startProcessLoopbackCapture(onPcm, {
      mode,
      targetPid,
    });

    track.addEventListener("ended", handleTrackEnded, { once: true });
    if (
      typeof navigator !== "undefined" &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.addEventListener === "function"
    ) {
      navigator.mediaDevices.addEventListener(
        "devicechange",
        handleDeviceChange,
      );
    }

    watchdogTimer = window.setInterval(() => {
      void probeAudioHealth();
    }, WATCHDOG_INTERVAL_MS);

    return {
      audioTrack: track,
      startInfo,
      stop,
    };
  } catch (err) {
    await stop();
    throw err;
  }
}
