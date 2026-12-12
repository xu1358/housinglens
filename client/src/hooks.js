import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

// Runs an async loader whenever deps change. Aborts the previous request,
// keeps the last data visible while a new request is loading.
export function useAsync(loader, deps, enabled = true) {
  const [state, setState] = useState({ data: null, error: null, loading: enabled });

  useEffect(() => {
    if (!enabled) {
      setState({ data: null, error: null, loading: false });
      return undefined;
    }
    const controller = new AbortController();
    setState((prev) => ({ data: prev.data, error: null, loading: true }));
    loader(controller.signal).then(
      (data) => setState({ data, error: null, loading: false }),
      (error) => {
        if (error.name !== 'AbortError') setState({ data: null, error, loading: false });
      },
    );
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, ...deps]);

  return state;
}

// Page filters live in the URL so a view can be linked and Back works.
// Returns current values (with defaults filled in) and a setter that merges.
export function useUrlState(defaults) {
  const [params, setParams] = useSearchParams();
  const values = useMemo(() => {
    const out = { ...defaults };
    for (const key of Object.keys(defaults)) {
      const raw = params.get(key);
      if (raw !== null) out[key] = raw;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  // Merges into the latest URL (functional form), so a delayed update such as a
  // debounced map move cannot overwrite a filter change made in the meantime.
  const update = (patch, { replace = false } = {}) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [key, value] of Object.entries(patch)) {
        if (value === null || value === undefined || value === '' || value === defaults[key]) next.delete(key);
        else next.set(key, String(value));
      }
      return next;
    }, { replace });
  };

  return [values, update];
}
