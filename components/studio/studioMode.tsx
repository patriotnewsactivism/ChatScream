/**
 * studioMode — the Simple / Advanced switch for the studio surface.
 *
 * The studio grew a control for every feature, which is great for someone
 * running a two-hour broadcast and heavy for someone going live for the
 * first time. Instead of maintaining two layouts, one switch decides how
 * much of the surface is shown:
 *
 *   simple   - the path to air, the AI staff, and what is on screen
 *   advanced - everything, unchanged
 *
 * Nothing is unmounted when a mode hides it. Hidden controls stay in the DOM
 * with the `hidden` attribute, so panel state survives a mode change and
 * assistive tech is told they are not available rather than them vanishing
 * mid-session.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type FC,
  type ReactNode,
} from 'react';

export type StudioMode = 'simple' | 'advanced';

const STORAGE_KEY = 'chatscream.studio.mode';

export interface StudioModeValue {
  mode: StudioMode;
  setMode: (mode: StudioMode) => void;
  toggleMode: () => void;
  /** Convenience flag: true when the full surface is shown. */
  isAdvanced: boolean;
}

const StudioModeContext = createContext<StudioModeValue>({
  mode: 'simple',
  setMode: () => {},
  toggleMode: () => {},
  isAdvanced: false,
});

function readStoredMode(): StudioMode | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'simple' || raw === 'advanced') return raw;
  } catch {
    // Private mode or a blocked storage API: fall through to the default.
  }
  return null;
}

export interface StudioModeProviderProps {
  children: ReactNode;
  /** Overrides storage. Used by tests and by the first-run experience. */
  initialMode?: StudioMode;
}

export const StudioModeProvider: FC<StudioModeProviderProps> = ({ children, initialMode }) => {
  const [mode, setModeState] = useState<StudioMode>(() => initialMode ?? readStoredMode() ?? 'simple');

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, mode);
    } catch {
      // Not being able to remember the choice must never break the studio.
    }
  }, [mode]);

  const setMode = useCallback((next: StudioMode) => setModeState(next), []);
  const toggleMode = useCallback(
    () => setModeState((current) => (current === 'simple' ? 'advanced' : 'simple')),
    [],
  );

  const value = useMemo<StudioModeValue>(
    () => ({ mode, setMode, toggleMode, isAdvanced: mode === 'advanced' }),
    [mode, setMode, toggleMode],
  );

  return <StudioModeContext.Provider value={value}>{children}</StudioModeContext.Provider>;
};

/**
 * Reads the current mode. Safe to call outside the provider: components then
 * behave as Simple, which is the conservative default.
 */
export function useStudioMode(): StudioModeValue {
  return useContext(StudioModeContext);
}
