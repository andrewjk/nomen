/**
 * Whether a string token (or the fragment after an interpolation) ends the
 * string: its last character is a quote that no backslash escapes. A
 * fragment like `"a\"` (the head of `"a\"\{x}"`) ends in an escaped quote and
 * so leaves the string open. `skip` is how many leading characters are not
 * part of the body (1 for a head token's opening quote).
 */
export default function closes_string(value: string, skip = 0): boolean {
	if (value.length <= skip || !value.endsWith('"')) return false;
	let backslashes = 0;
	for (let i = value.length - 2; i >= skip && value[i] === "\\"; i--) backslashes++;
	return backslashes % 2 === 0;
}
