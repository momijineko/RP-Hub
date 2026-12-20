// The helper mounts its settings in a detached document. Keep its JSON edit
// contract without shipping another application's bundled editor and icon set.
export const Mode = { tree: 'tree', text: 'text' };
export const ValidationSeverity = { error: 'error' };
export function createJSONEditor({ target, props }) {
    const field = document.createElement('textarea');
    const render = content => { field.value = content.text ?? JSON.stringify(content.json, null, 2); };
    function validate() {
        try {
            const issues = props.validator?.(JSON.parse(field.value));
            return issues?.length ? issues : undefined;
        } catch (error) { return [{ message: error.message, severity: ValidationSeverity.error }]; }
    }
    field.addEventListener('input', () => {
        const issues = validate();
        field.setCustomValidity(issues?.[0].message || '');
        if (!issues) props.onChange({ json: JSON.parse(field.value) });
    });
    render(props.content);
    target.append(field);
    return { validate, destroy: () => field.remove(), updateProps(next) {
        props = { ...props, ...next };
        if (next.content) render(next.content);
    } };
}
