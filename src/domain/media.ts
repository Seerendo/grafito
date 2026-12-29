const VIDEO = /\.(mp4|m4v|webm|mov|mkv|ogv|avi|wmv|mpe?g|3gp)$/i;
const AUDIO = /\.(mp3|ogg|oga|opus|wav|m4a|aac|flac)$/i;

/**
 * Whether a file is played, and as what. It says nothing of what a browser can play: that is only
 * known by trying (MediaPlayer.tsx). Some systems give no type for a video, so its name counts too.
 */
export function mediaKind(mime: string, name: string): "video" | "audio" | null {
  if (/^video\//i.test(mime)) return "video";
  if (/^audio\//i.test(mime)) return "audio";
  if (mime && !/^application\/(octet-stream|ogg|x-matroska)$/i.test(mime)) return null;
  return VIDEO.test(name) ? "video" : AUDIO.test(name) ? "audio" : null;
}
