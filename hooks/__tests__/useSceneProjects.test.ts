import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { PROJECTS_STORAGE_KEY, useSceneProjects } from '../useSceneProjects';
import { useScenes } from '../useScenes';
import type { Scene } from '../../types';

const scene = (id: string, name: string): Scene => ({ id, name, sources: [] });

describe('useSceneProjects', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('saves a snapshot of the library as a named project and persists it', () => {
    const { result } = renderHook(() => useSceneProjects());
    let saved: ReturnType<typeof result.current.saveProject> | undefined;
    act(() => {
      saved = result.current.saveProject('Primetime', [scene('a', 'A'), scene('b', 'B')], 'b');
    });
    expect(saved!.name).toBe('Primetime');
    expect(saved!.scenes.map((s) => s.id)).toEqual(['a', 'b']);
    expect(saved!.activeSceneId).toBe('b');
    expect(saved!.createdAt).toBeTruthy();

    const stored = JSON.parse(localStorage.getItem(PROJECTS_STORAGE_KEY) || '[]');
    expect(stored).toHaveLength(1);
    expect(stored[0].name).toBe('Primetime');

    const reloaded = renderHook(() => useSceneProjects());
    expect(reloaded.result.current.projects.map((p) => p.name)).toEqual(['Primetime']);
    expect(reloaded.result.current.getProject(saved!.id)?.activeSceneId).toBe('b');
    expect(reloaded.result.current.getProject('missing')).toBeNull();
  });

  it('stores a null active scene when the id is not in the snapshot', () => {
    const { result } = renderHook(() => useSceneProjects());
    let saved: ReturnType<typeof result.current.saveProject> | undefined;
    act(() => {
      saved = result.current.saveProject('No Active', [scene('a', 'A')], 'ghost');
    });
    expect(saved!.activeSceneId).toBeNull();
  });

  it('renames and deletes projects, ignoring blank renames', () => {
    const { result } = renderHook(() => useSceneProjects());
    act(() => {
      result.current.saveProject('Old Name', [scene('a', 'A')], null);
    });
    const id = result.current.projects[0].id;
    act(() => result.current.renameProject(id, '  New Name  '));
    expect(result.current.projects[0].name).toBe('New Name');
    act(() => result.current.renameProject(id, '   '));
    expect(result.current.projects[0].name).toBe('New Name');
    act(() => result.current.deleteProject(id));
    expect(result.current.projects).toHaveLength(0);
  });

  it('applies a saved project back into the scene library with its live scene', () => {
    const { result } = renderHook(() => ({
      scenes: useScenes(),
      projects: useSceneProjects(),
    }));
    act(() => {
      result.current.scenes.addScene('Live Show');
    });
    const liveId = result.current.scenes.scenes.find((s) => s.name === 'Live Show')!.id;
    act(() => result.current.scenes.switchScene(liveId));

    let projectId = '';
    act(() => {
      projectId = result.current.projects.saveProject(
        'Tonight',
        result.current.scenes.scenes,
        result.current.scenes.activeSceneId,
      ).id;
    });

    act(() => result.current.scenes.resetScenes());
    expect(result.current.scenes.scenes.map((s) => s.name)).not.toContain('Live Show');

    const project = result.current.projects.getProject(projectId)!;
    act(() => result.current.scenes.loadScenes(project.scenes, project.activeSceneId));
    expect(result.current.scenes.scenes.map((s) => s.name)).toContain('Live Show');
    expect(result.current.scenes.activeScene?.name).toBe('Live Show');
  });
});
