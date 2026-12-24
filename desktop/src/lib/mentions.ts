function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function hasMentionForUser(
  content: string,
  username: string | null | undefined,
): boolean {
  if (!content) return false;
  if (
    /(^|[^a-zA-Z0-9_.])@(?:everyone|here)(?=$|[^a-zA-Z0-9_.]|\.(?=$|[^a-zA-Z0-9_.]))/i.test(
      content,
    )
  ) {
    return true;
  }
  if (!username) return false;
  const escaped = escapeRegExp(username);
  const regex = new RegExp(
    `(^|[^a-zA-Z0-9_.])@${escaped}(?=$|[^a-zA-Z0-9_.]|\\.(?=$|[^a-zA-Z0-9_.]))`,
    "i",
  );
  return regex.test(content);
}
