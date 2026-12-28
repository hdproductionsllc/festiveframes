export type CaptionVoice = "funny" | "sassy" | "dramatic" | "genz";
export const CAPTION_VOICES: { id: CaptionVoice; label: string }[] = [
  { id: "funny", label: "Funny" }, { id: "sassy", label: "Sassy" },
  { id: "dramatic", label: "Dramatic" }, { id: "genz", label: "Gen-Z" },
];
export function isCaptionVoice(v: unknown): v is CaptionVoice {
 return v === "funny" || v === "sassy" || v === "dramatic" || v === "genz";
}
