/** Rules whose fixes benefit most from characterization tests; they are picked first. */
export const PREFERRED_RULE_IDS = new Set(["S3776", "S3358"]);
/** Rename-only rules go last so the night is not a pile of renames. */
export const LAST_RULE_IDS = new Set(["S7726"]);

export function ruleId(rule: string): string {
  const index = rule.lastIndexOf(":");
  return index >= 0 ? rule.slice(index + 1) : rule;
}

export function rulePriority(rule: string): number {
  const id = ruleId(rule);
  if (PREFERRED_RULE_IDS.has(id)) return 0;
  if (LAST_RULE_IDS.has(id)) return 2;
  return 1;
}
