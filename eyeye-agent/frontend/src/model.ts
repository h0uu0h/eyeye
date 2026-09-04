export type Audience = "doctor" | "parent" | "child";

export const AUDIENCE_LABEL: Record<Audience, string> = {
  doctor: "医生",
  parent: "家长",
  child: "儿童",
};

export const AUDIENCE_OPTIONS = [
  { value: "doctor", label: "医生" },
  { value: "parent", label: "家长" },
  { value: "child", label: "儿童" },
] as const;
