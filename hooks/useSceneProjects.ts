import { useCallback, useEffect, useMemo, useState } from 'react';
import { ProductionProject, Scene } from '../types';

/**
 * Named production projects — reusable scene collections.
 *
 * A project is a snapshot of a whole scene library plus which scene was live
 * when it was saved. Saving a project captures the current library;
 * applying one hands its scenes back to the caller (hooks/useScenes
 * `loadScenes`), which replaces the library as one undoable edit.
 *
 * Storage: localStorage under `chatscream.projects.v1`. There is no
 * account-sync endpoint for project metadata yet (the docx asks for one);
 * projects are local-only until a backend route exists, and this is reported
 * as a gap rather than faked.
 */
export const PROJECTS_STORAGE_KEY = 'chatscream.projects.v1';

const nowIso = () => new Date().toISOString();

const newId = () => `project_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

const isSceneLike = (v: unknown): v is Scene => {
  if (!v || typeof v !== 'object') return false;
  const s = v as Partial<Scene>;
  return typeof s.id === 'string' && typeof s.name === 'string' && Array.isArray(s.sources);
};

const isProject = (v: unknown): v is ProductionProject => {
  if (!v || typeof v !== 'object') return false;
  const p = v as Partial<ProductionProject>;
  return (
    typeof p.id === 'string' &&
    typeof p.name === 'string' &&
    Array.isArray(p.scenes) &&
    p.scenes.every(isSceneLike)
  );
};

const readStored = (): ProductionProject[] => {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(PROJECTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isProject);
  } catch {
    return [];
  }
};

export interface UseSceneProjectsResult {
  projects: ProductionProject[];
  /** Snapshot the given library as a new named project. */
  saveProject: (name: string, scenes: Scene[], activeSceneId: string | null) => ProductionProject;
  /** Fetch a project for applying; null when the id is unknown. */
  getProject: (id: string) => ProductionProject | null;
  renameProject: (id: string, name: string) => void;
  deleteProject: (id: string) => void;
}

export const useSceneProjects = (): UseSceneProjectsResult => {
  const [projects, setProjects] = useState<ProductionProject[]>(() => readStored());

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(projects));
    } catch {
      // A full or blocked quota costs persistence, not the session.
    }
  }, [projects]);

  const saveProject = useCallback((name: string, scenes: Scene[], activeSceneId: string | null) => {
    const stamp = nowIso();
    const project: ProductionProject = {
      id: newId(),
      name: name.trim() || 'Untitled Project',
      scenes: scenes.map((s) => ({
        ...s,
        sources: s.sources.map((src) => ({ ...src })),
        transition: s.transition ? { ...s.transition } : undefined,
      })),
      activeSceneId: activeSceneId && scenes.some((s) => s.id === activeSceneId) ? activeSceneId : null,
      createdAt: stamp,
      updatedAt: stamp,
    };
    setProjects((prev) => [...prev, project]);
    return project;
  }, []);

  const getProject = useCallback(
    (id: string) => projects.find((p) => p.id === id) ?? null,
    [projects],
  );

  const renameProject = useCallback((id: string, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setProjects((prev) =>
      prev.map((p) => (p.id === id ? { ...p, name: trimmed, updatedAt: nowIso() } : p)),
    );
  }, []);

  const deleteProject = useCallback((id: string) => {
    setProjects((prev) => prev.filter((p) => p.id !== id));
  }, []);

  return useMemo(
    () => ({ projects, saveProject, getProject, renameProject, deleteProject }),
    [projects, saveProject, getProject, renameProject, deleteProject],
  );
};
