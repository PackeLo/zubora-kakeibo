export type IdPrefix =
  | "usr"
  | "cat"
  | "tag"
  | "es"
  | "esi"
  | "ent"
  | "rct"
  | "fa"
  | "tsu"
  | "tsp"
  | "dex"
  | "arch"
  | "aexp";

export function newId(prefix: IdPrefix): string {
  const random = crypto.randomUUID().replaceAll("-", "");
  return `${prefix}_${random}`;
}
