// src/hooks/useSectionProgress.ts
import { useState, useEffect, useCallback, useMemo, Dispatch } from "react";
import {
  loadProgress as loadFromStorage,
  saveProgress as saveToStorage,
  ANONYMOUS_USER_ID_PLACEHOLDER,
} from "../lib/localStorageUtils";
import { useProgressActions } from "../stores/progressStore";
import { useAuthStore } from "../stores/authStore";
import { LessonId, SectionId, UnitId } from "../types/data";

type HookSetStateAction<S> = S | ((prevState: S) => S);

export function useSectionProgress<TState extends object>(
  unitId: UnitId,
  lessonId: LessonId,
  sectionId: SectionId,
  storageSubKey: string,
  initialState: TState,
  checkCompletion: (state: TState) => boolean
): [TState, Dispatch<HookSetStateAction<TState>>, boolean] {
  const authUser = useAuthStore((state) => state.user);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);

  // Determine the userId to be used for storage keys.
  // This value will react to auth changes due to useAuthStore.
  const currentStorageUserId = useMemo(() => {
    return isAuthenticated && authUser
      ? authUser.userId
      : ANONYMOUS_USER_ID_PLACEHOLDER;
  }, [isAuthenticated, authUser]);

  const loadState = (): TState => {
    const saved = loadFromStorage<Partial<TState>>(
      currentStorageUserId,
      storageSubKey
    );
    return saved !== null && typeof saved === "object"
      ? ({ ...initialState, ...saved } as TState)
      : initialState;
  };

  const [state, setStateInternal] = useState<TState>(loadState);

  // Reload from storage when the user or storage key changes.
  const [loadedFrom, setLoadedFrom] = useState({
    userId: currentStorageUserId,
    key: storageSubKey,
  });
  if (
    loadedFrom.userId !== currentStorageUserId ||
    loadedFrom.key !== storageSubKey
  ) {
    setLoadedFrom({ userId: currentStorageUserId, key: storageSubKey });
    setStateInternal(loadState());
  }

  const { completeSection } = useProgressActions();
  const isLocallyComplete = useMemo(
    () => checkCompletion(state),
    [state, checkCompletion]
  );

  const setPersistedState = useCallback(
    (valueOrFn: HookSetStateAction<TState>) => {
      setStateInternal((prevState) => {
        const newState =
          typeof valueOrFn === "function"
            ? (valueOrFn as (prevState: TState) => TState)(prevState)
            : valueOrFn;
        saveToStorage<TState>(currentStorageUserId, storageSubKey, newState);
        return newState;
      });
    },
    [storageSubKey, currentStorageUserId]
  );

  useEffect(() => {
    if (isLocallyComplete) {
      completeSection(unitId, lessonId, sectionId);
    }
  }, [isLocallyComplete, state, unitId, lessonId, sectionId, completeSection]);

  return [state, setPersistedState, isLocallyComplete];
}
