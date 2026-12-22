export type Visibility = "visible" | "masked" | "hidden";
export type ModerationResult = { publicBody: string; visibility: Visibility; reasons: string[] };

const severe = [
  /(?:我要|我會|老子要|準備)(?:殺|砍|打死|弄死)(?:了)?(?:你|妳|他|她|大家)/u,
  /(?:你|妳)(?:給我)?(?:去死|活該死|不配活|全家死光)/u,
  /(?:你|妳)(?:就是|是|這個)(?:廢物|垃圾|賤人|畜生|婊子)/u,
  /(?:強姦|性侵)(?:你|妳|他|她)|(?:約炮|裸聊|傳裸照|發裸照|賣淫|兒童色情)/u,
  /(?:i(?:will|'ll)?kill(?:you|them)|killyourself|fuckyou)/iu,
];
const masks: [string, RegExp][] = [
  ["個人聯絡資訊", /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|(?:\+?886[\s-]?9|09)(?:[\s-]?\d){8}|\b[A-Z][12]\d{8}\b/giu],
  ["不當用語", /幹你娘|干你娘|操你媽|操你妈|他媽的|他妈的|媽的|妈的|靠北|靠爸|靠腰|三小|王八蛋|混蛋|白癡|白痴|智障|賤人|婊子|Fuck(?:ing)?\b|\b(?:shit|bitch|asshole|motherfucker)\b/giu],
];

const compactText = (value: string) => value.replace(new RegExp("[\\s\\p{P}\\p{S}]", "gu"), "");

export function moderateMessage(original: string): ModerationResult {
  const normalized = original.normalize("NFKC").replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu, "");
  const compact = compactText(normalized);
  const hasPersonalInfo = normalized.replace(masks[0][1], "＊＊") !== normalized;
  if (severe.some((pattern) => pattern.test(normalized) || pattern.test(compact))) {
    return { publicBody: "", visibility: "hidden", reasons: ["可能含有人身攻擊、暴力威脅或性騷擾", ...(hasPersonalInfo ? ["個人聯絡資訊"] : [])] };
  }
  let publicBody = normalized;
  const reasons: string[] = [];
  for (const [reason, pattern] of masks) {
    const next = publicBody.replace(pattern, "＊＊");
    if (next !== publicBody) reasons.push(reason);
    publicBody = next;
  }
  // Obfuscated terms cannot safely be mapped back to the original character spans.
  if (masks.slice(1).some(([, pattern]) => compactText(publicBody).replace(pattern, "＊＊") !== compactText(publicBody))) {
    return { publicBody: "", visibility: "hidden", reasons: ["疑似規避不當用語過濾", ...reasons] };
  }
  return reasons.length
    ? { publicBody, visibility: "masked", reasons }
    : { publicBody: original, visibility: "visible", reasons: [] };
}

export function validMessageBody(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 &&
    Array.from(value).length <= 500 && !value.includes("\u0000");
}
