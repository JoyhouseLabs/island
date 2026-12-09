import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { ApiError } from "../../core/errors.js";

const probe = promisify(execFile);
const formats: Record<string, string> = { "audio/webm": "webm", "audio/mp4": "mp4" };

export async function checkRecording(bytes: Buffer, mime: string) {
  const format = formats[mime];
  if (!format) throw new ApiError(415, "UNSUPPORTED_AUDIO", "请选择浏览器录制的语音。");
  const directory = await mkdtemp(join(tmpdir(), "island-voice-"));
  try {
    const file = join(directory, "recording");
    await writeFile(file, bytes, { mode: 0o600 });
    const { stdout } = await probe(process.env.FFPROBE_PATH || "ffprobe", [
      "-v", "error", "-protocol_whitelist", "file", "-f", format,
      "-show_packets", "-show_entries", "stream=codec_type,codec_name:format=duration:packet=pts_time,duration_time",
      "-of", "json", file,
    ], { timeout: 5000, maxBuffer: 768 * 1024 });
    const { format: info, packets, streams } = JSON.parse(stdout) as {
      format?: { duration?: string };
      packets?: { pts_time?: string; duration_time?: string }[];
      streams?: { codec_type: string; codec_name: string }[];
    };
    if (streams?.length !== 1 || streams[0]?.codec_type !== "audio" ||
        !["opus", "aac"].includes(streams[0].codec_name) || !packets?.length)
      throw new Error("Unsupported recording");
    let begin = Infinity, end = -Infinity, total = 0;
    for (const packet of packets) {
      const start = Number(packet.pts_time);
      const length = Number(packet.duration_time);
      if (!Number.isFinite(start) || !Number.isFinite(length) || length <= 0)
        throw new Error("Invalid packet timing");
      begin = Math.min(begin, start);
      end = Math.max(end, start + length);
      total += length;
    }
    // Allow encoder padding and the final frame at the browser's 30-second stop.
    const duration = Math.max(end - begin, total, Number(info?.duration) || 0);
    if (duration > 30.5)
      throw new ApiError(413, "AUDIO_TOO_LONG", "每次最多说 30 秒，请缩短一点。");
    if (duration < 0.25)
      throw new ApiError(400, "INVALID_AUDIO", "录音太短，请再说一次。");
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new ApiError(503, "VOICE_UNAVAILABLE", "语音暂时不可用，可以先打字。");
    throw new ApiError(400, "INVALID_AUDIO", "这段录音没法读取，请重新录一遍。");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
