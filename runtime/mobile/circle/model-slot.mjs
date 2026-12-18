const providerKey = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const modelKey = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/;
const secretPrefix = /^(?:(?:sk|gh[opusr]|bearer|github_pat|hf|xox[baprs])[_-]|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{20})/i;

/** A reference to a host-approved model, never an arbitrary URL, key or request override. */
export function circleModelSlot(value) {
  if (value == null) return null;
  if (typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join() !== 'model,provider'
      || typeof value.provider !== 'string' || typeof value.model !== 'string'
      || !providerKey.test(value.provider) || !modelKey.test(value.model) || value.model.includes('://')
      || secretPrefix.test(value.provider) || secretPrefix.test(value.model)) {
    throw Object.assign(new Error('Invalid circle backup model'), {code:'CIRCLE_INVALID_BACKUP_MODEL'});
  }
  return {provider:value.provider, model:value.model};
}
