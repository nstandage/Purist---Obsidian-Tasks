// Reading note properties (frontmatter values) as text.

/** "[[Folder/Note|Alias]]" -> "Alias", plain text unchanged. */
export function linkName(value: string): string {
	const m = /^\s*\[\[([^\]|]*)(?:\|([^\]]*))?\]\]\s*$/.exec(value);
	if (!m) return value.trim();
	return (m[2] ?? (m[1] as string).split('/').pop() ?? '').trim();
}

/**
 * A property as text. A list gives its first item. An unquoted `[[Note]]` is
 * read by YAML as a list inside a list, so it comes back as the link it was
 * written as, the same as the quoted form.
 */
export function scalar(value: unknown): string {
	if (Array.isArray(value) && Array.isArray(value[0])) {
		const inner = scalar(value[0]);
		return inner ? `[[${inner}]]` : '';
	}
	const single = Array.isArray(value) ? value[0] : value;
	return typeof single === 'string' ? single.trim() : '';
}
