'use strict';

// Narrow ACP v1 select-option policy. Categories are UX metadata, not a
// security boundary. Accept only explicitly reviewed model-related selectors;
// the backend must also be independently trusted. No mode, account, provider,
// credential, tool or permission controls are exposed by this helper.
// See https://agentclientprotocol.com/protocol/v1/session-config-options.
const SAFE_IDS = new Map([
  ['model', 'model'],
  ['context_size', 'model_config'],
  ['effort', 'thought_level'],
  ['fast', 'speed'],
]);
const MAX_CONFIG_OPTIONS = 32;
const MAX_GROUPS = 32;
const MAX_VALUES_PER_OPTION = 128;
const MAX_TOTAL_VALUES = 256;
const ALLOWED_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (object, key) => Object.hasOwn(object, key);
const fail = () => { throw Error('Restricted ACP config option policy violation'); };
const unsafe = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;

function normalizedText(value, max, {allowEmpty = false} = {}) {
  if (typeof value !== 'string' || value.length > max ||
      (!allowEmpty && value.length === 0) || value.trim() !== value || unsafe.test(value)) fail();
  return value;
}

function identifier(value) {
  if (typeof value !== 'string' || !ALLOWED_ID.test(value)) fail();
  return value;
}

function valueId(value) {
  // These are opaque protocol strings, never commands or filenames.
  return normalizedText(value, 256);
}

function allowedValue(id, value) {
  const result = valueId(value);
  // ACP v1 documents context_size as a model_config select. Keep this
  // only for bounded token-count-like values, not a generic model_config
  // switch: dynamic workflows, networking, auth and permissions stay out.
  if (id === 'context_size') {
    const match = /^([1-9][0-9]{0,7})([kKmM]?)$/.exec(result);
    if (!match) fail();
    const unit = match[2].toLowerCase();
    if (Number(match[1]) * (unit === 'k' ? 1000 : unit === 'm' ? 1000000 : 1) > 10000000) fail();
  }
  return result;
}

function label(value) { return normalizedText(value, 200); }

function description(source, destination) {
  if (own(source, 'description')) {
    destination.description = normalizedText(source.description, 200, {allowEmpty:true});
  }
}

// Return fresh JSON-safe objects and a private allowed-values snapshot. Strip
// unsupported options (a standard agent can legitimately advertise modes).
// Malformed supported options invalidate the advertisement rather than being
// silently selected or normalized to a different value. Duplicate identifiers
// across the whole list, even in filtered options, are ambiguous and refused.
function sanitizeConfigOptions(input) {
  if (input === undefined) return { options: [], allowed: new Map() };
  if (!Array.isArray(input) || input.length > MAX_CONFIG_OPTIONS) fail();
  const options = [], allowed = new Map(), seenIds = new Set();
  let totalValues = 0;
  for (const source of input) {
    if (!object(source)) fail();
    const id = identifier(source.id);
    if (seenIds.has(id)) fail();
    seenIds.add(id);
    if (!SAFE_IDS.has(id) || source.category !== SAFE_IDS.get(id) || source.type !== 'select') continue;
    const clean = {id, name: label(source.name), category: source.category, type:'select',
      currentValue: allowedValue(id, source.currentValue), options: []};
    description(source, clean);
    const values = new Set();
    function entry(v) {
      if (!object(v) || own(v,'group') || own(v,'options')) fail();
      const result = {value:allowedValue(id,v.value), name:label(v.name)};
      if (values.has(result.value) || values.size >= MAX_VALUES_PER_OPTION || totalValues >= MAX_TOTAL_VALUES) fail();
      values.add(result.value); totalValues++;
      description(v,result);
      return result;
    }
    const list = source.options;
    if (!Array.isArray(list) || !list.length || list.length > MAX_VALUES_PER_OPTION ||
        !object(list[0])) fail();
    const grouped = own(list[0],'group');
    if (grouped) {
      if (list.length > MAX_GROUPS) fail();
      const groups = new Set();
      clean.options = Array.from(list,g => {
        if (!object(g) || own(g,'value') || !Array.isArray(g.options) ||
            !g.options.length || g.options.length > MAX_VALUES_PER_OPTION) fail();
        const group = identifier(g.group);
        if (groups.has(group)) fail();
        groups.add(group);
        return {group,name:label(g.name),options:Array.from(g.options,entry)};
      });
    } else {
      clean.options = Array.from(list,entry);
    }
    if (!values.has(clean.currentValue)) fail();
    options.push(clean);
    allowed.set(id,values);
  }
  return {options,allowed};
}

// The caller selects the authorization snapshot of the exact known session;
// this helper does not resolve or mutate session state.
function validateSetConfigOption(params, allowed) {
  if (!object(params) || !(allowed instanceof Map) ||
      Object.keys(params).some(key => !['sessionId','configId','value','type'].includes(key))) fail();
  const sessionId = normalizedText(params.sessionId,128);
  const configId = identifier(params.configId);
  const value = allowedValue(configId,params.value);
  if (own(params,'type') && params.type !== 'select') fail();
  const values = allowed.get(configId);
  if (!SAFE_IDS.has(configId) || !(values instanceof Set) || !values.has(value)) fail();
  return {sessionId,configId,value};
}

module.exports = {sanitizeConfigOptions,validateSetConfigOption};
