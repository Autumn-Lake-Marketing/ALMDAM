import { BROWSER_POSTER_MAX_BYTES, BROWSER_POSTER_MAX_EDGE, BROWSER_POSTER_TARGET_BYTES, fitPoster, isVideoMime, posterTime } from "@/lib/video-media-rules";

/**
 * A poster frame of a video the person is uploading, taken in the browser from the local file
 * (Cloudinary removal, part C), so the video has a picture in the Library before ALMDAM's video
 * worker makes its own. A small JPEG data URL (at most 960 px, about 160 KB), or null when this
 * browser cannot decode the video (HEVC on some browsers, AVI, …) or it takes too long. Never
 * blocks or fails the upload. Nothing leaves the browser except with the register request.
 */
export async function captureVideoPoster(file: File, timeoutMs = 8000): Promise<string | null> {
  if (typeof document === "undefined" || !isVideoMime(file.type)) return null;
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const frame = new Promise<string | null>((resolve) => {
      video.onerror = () => resolve(null);
      video.onloadedmetadata = () => {
        video.currentTime = posterTime(video.duration);
      };
      video.onseeked = () => {
        try {
          const size = fitPoster(video.videoWidth, video.videoHeight, BROWSER_POSTER_MAX_EDGE);
          if (!size.width || !size.height) return resolve(null);
          const canvas = document.createElement("canvas");
          canvas.width = size.width;
          canvas.height = size.height;
          const ctx = canvas.getContext("2d");
          if (!ctx) return resolve(null);
          ctx.drawImage(video, 0, 0, size.width, size.height);
          // Lower the quality until it fits the register request's limit.
          // Lower the quality until it is about 160 KB; else the smallest the server still takes.
          let smallest: string | null = null;
          for (const quality of [0.8, 0.65, 0.5, 0.35]) {
            const data = canvas.toDataURL("image/jpeg", quality);
            if (data.length * 0.75 <= BROWSER_POSTER_TARGET_BYTES) return resolve(data);
            if (!smallest || data.length < smallest.length) smallest = data;
          }
          resolve(smallest && smallest.length * 0.75 <= BROWSER_POSTER_MAX_BYTES * 0.95 ? smallest : null);
        } catch {
          resolve(null);
        }
      };
    });
    video.src = url;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    return await Promise.race([frame, timeout]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}
