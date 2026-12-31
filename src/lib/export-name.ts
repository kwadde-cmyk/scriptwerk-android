/** Download prefix. An empty policy name keeps the scriptwerk- names. */
export function exportBase(policyName: string): string {
  const slug = policyName
    .trim()
    // Control characters are stripped from download names on purpose.
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return slug || "scriptwerk";
}
