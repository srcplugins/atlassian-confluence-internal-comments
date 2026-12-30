/** Whether a rendered field has the id the app gave it, which UI Kit may prefix. */
export const hasId = ({ props }, id) => props.id === id || String(props.id).endsWith(`-${id}`);

/**
 * A UI Kit text field of a mounted resource (support/ui-render.mjs) as Confluence's page shows it,
 * as measured there: a field given a `value` is put back to the last one the page received after
 * each key, until the render that key caused arrives. Here that render always arrives one key late,
 * as on a slow machine. A field without a `value` keeps what was typed, unless the app replaces it
 * with a new field (another key, or one shown again), which starts with its `defaultValue`. Keys go
 * to the handler the page has received, as the host sends them. A real browser proves the same in
 * the hosted journey IC-01.
 */
export function hostField(ui, id) {
  const bridge = ui.bridge;
  // A field the app doesn't show has no text: null.
  const rendered = () => {
    const { key = null, props = null } =
      [...ui.all('TextArea'), ...ui.all('Textfield')].find((t) => hasId(t, id)) ?? {};
    return { key, props: props && { ...props } };
  };
  const initial = ({ props }) => props && (props.value ?? props.defaultValue ?? '');
  const onItsWay = [];
  let received = rendered();
  let shown = initial(received);
  ui.bridge = (cmd, data) => {
    const answered = bridge(cmd, data);
    if (cmd === 'reconcile') onItsWay.push(rendered());
    return answered;
  };
  const show = () => {
    if (received.props && 'value' in received.props) shown = received.props.value;
  };
  const arrive = (count) => {
    for (const next of onItsWay.splice(0, count)) {
      if (next.key !== received.key || !received.props || !next.props) shown = initial(next);
      received = next;
      show();
    }
  };
  return {
    shown: () => shown,
    autoFocus: () => Boolean(received.props.autoFocus),
    focus: () => received.props.onFocus(),
    blur: () => received.props.onBlur(),
    async press(key) {
      const before = onItsWay.length;
      shown = key === 'Backspace' ? shown.slice(0, -1) : shown + key;
      received.props.onChange({ target: { value: shown } });
      show();
      await new Promise((r) => setImmediate(r));
      arrive(before);
    },
    async type(text) {
      for (const key of text) await this.press(key);
    },
    /** Every render sent so far arrives. */
    settle: () => arrive(onItsWay.length),
  };
}
