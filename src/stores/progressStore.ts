import { useCallback, useSyncExternalStore } from "react";
import { create } from "zustand";
import {
  persist,
  createJSONStorage,
  StateStorage,
  devtools,
} from "zustand/middleware";
import { immer } from "zustand/middleware/immer";
import * as apiService from "../lib/apiService"; // Your API service
import type {
  SectionCompletionInput as ApiSectionCompletionInput, // Renaming to avoid conflict if we redefine locally
  UserProgressData,
} from "../types/apiServiceTypes";
import { ANONYMOUS_USER_ID_PLACEHOLDER } from "../lib/localStorageUtils";
import { IsoTimestamp, LessonId, SectionId, UnitId } from "../types/data";
import { PROGRESS_CONFIG } from "../config/constants";
import { storeCoordinator } from "./storeCoordination";

export const BASE_PROGRESS_STORE_KEY = PROGRESS_CONFIG.STORAGE_KEY;

// Define SectionCompletionInput to include unitId, as it's needed for store and potentially API
interface SectionCompletionInput extends ApiSectionCompletionInput {
  unitId: UnitId; // Ensure this is part of the action data
  // lessonId and sectionId are already in ApiSectionCompletionInput
}

// Draft content stored locally (not synced to server except firstPassingCode)
export interface SectionDraftContent {
  code?: string; // User's draft code
  isModified?: boolean; // true if user changed from initialCode
  lastModifiedAt?: number; // timestamp
  quizSelections?: any; // For quiz sections (future)
  firstPassingCode?: string; // First passing code for teacher audit (future)
  firstPassingTimestamp?: number; // When first passed (future)
}

const EMPTY_COMPLETED_SECTIONS: { [sectionId: SectionId]: IsoTimestamp } = {};

interface ProgressStateData {
  completion: {
    [unitId: UnitId]: {
      [lessonId: LessonId]: {
        // lessonId here is the GUID
        [sectionId: SectionId]: IsoTimestamp; // timestamp string
      };
    };
  };
  drafts: {
    [unitId: UnitId]: {
      [lessonId: LessonId]: {
        [sectionId: SectionId]: SectionDraftContent;
      };
    };
  };
  attemptCounters: {
    [unitId: UnitId]: {
      [lessonId: LessonId]: {
        [sectionId: SectionId]: number; // Counter for wrong attempts
      };
    };
  };
  penaltyEndTime: number | null;
  offlineActionQueue: SectionCompletionInput[]; // Now uses the extended SectionCompletionInput
  isSyncing: boolean;
  lastSyncError: string | null;
  currentCustomReflectionDraftId: SectionId | null; // Current in-progress custom reflection
}

interface ProgressActions {
  completeSection: (
    unitId: UnitId,
    lessonId: LessonId,
    sectionId: SectionId,
    attemptsBeforeSuccess?: number,
    firstCompletionContent?: string | null
  ) => Promise<void>;
  isSectionComplete: (
    unitId: UnitId,
    lessonId: LessonId,
    sectionId: SectionId
  ) => boolean;
  getCompletedSections: (
    // Returns sections for a specific lesson within a unit
    unitId: UnitId,
    lessonId: LessonId
  ) => {
    [sectionId: SectionId]: IsoTimestamp;
  };
  resetLessonProgress: (unitId: UnitId, lessonId: LessonId) => void;
  resetAllProgress: () => void;
  startPenalty: () => void;
  clearPenalty: () => void;
  setServerProgress: (serverData: UserProgressData) => void;
  processOfflineQueue: () => Promise<void>;
  extractAnonymousCompletions: () => SectionCompletionInput[];
  syncProgressAfterLogin: (
    anonymousCompletions: SectionCompletionInput[]
  ) => Promise<UserProgressData>;
  _addToOfflineQueue: (action: SectionCompletionInput) => void;
  // Attempt counter management
  incrementAttemptCounter: (
    unitId: UnitId,
    lessonId: LessonId,
    sectionId: SectionId
  ) => void;
  getAttemptCounter: (
    unitId: UnitId,
    lessonId: LessonId,
    sectionId: SectionId
  ) => number;
  resetAttemptCounter: (
    unitId: UnitId,
    lessonId: LessonId,
    sectionId: SectionId
  ) => void;
  extractAnonymousAttemptCounters: () => ProgressStateData["attemptCounters"];
  mergeAttemptCountersAfterLogin: (
    anonymousCounters: ProgressStateData["attemptCounters"]
  ) => void;
  // Draft management (local-only persistence)
  saveDraft: (
    unitId: UnitId,
    lessonId: LessonId,
    sectionId: SectionId,
    draft: SectionDraftContent
  ) => void;
  getDraft: (
    unitId: UnitId,
    lessonId: LessonId,
    sectionId: SectionId
  ) => SectionDraftContent | null;
  extractAnonymousDrafts: () => ProgressStateData["drafts"];
  mergeDraftsAfterLogin: (anonymousDrafts: ProgressStateData["drafts"]) => void;
  // Custom reflection draft ID management
  getCurrentCustomReflectionId: () => SectionId;
  startNewCustomReflection: () => SectionId;
  clearCustomReflectionDraft: () => void;
}

interface ProgressState extends ProgressStateData {
  actions: ProgressActions;
}

const initialProgressData: ProgressStateData = {
  completion: {},
  drafts: {},
  attemptCounters: {},
  penaltyEndTime: null,
  offlineActionQueue: [],
  isSyncing: false,
  lastSyncError: null,
  currentCustomReflectionDraftId: null,
};

const createUserSpecificStorage = (baseKey: string): StateStorage => {
  const getEffectiveKey = (): string => {
    const authState = storeCoordinator.getCurrentAuthState();
    const userId = authState.userId || ANONYMOUS_USER_ID_PLACEHOLDER;
    return `${userId}_${baseKey}`;
  };
  return {
    getItem: (_name) => localStorage.getItem(getEffectiveKey()),
    setItem: (_name, value) => localStorage.setItem(getEffectiveKey(), value),
    removeItem: (_name) => localStorage.removeItem(getEffectiveKey()),
  };
};

export const useProgressStore = create<ProgressState>()(
  devtools(
    immer(
      persist(
        (set, get) => ({
          ...initialProgressData,
          actions: {
            _addToOfflineQueue: (action) => {
              set((state) => ({
                offlineActionQueue: [...state.offlineActionQueue, action],
                lastSyncError: null,
              }));
            },
            incrementAttemptCounter: (unitId, lessonId, sectionId) => {
              set((state) => {
                // With Immer, we mutate the draft directly
                if (!state.attemptCounters[unitId])
                  state.attemptCounters[unitId] = {};
                if (!state.attemptCounters[unitId][lessonId])
                  state.attemptCounters[unitId][lessonId] = {};
                state.attemptCounters[unitId][lessonId][sectionId] =
                  (state.attemptCounters[unitId][lessonId][sectionId] || 0) + 1;
                // Don't return anything - Immer tracks the mutations
              });
            },
            getAttemptCounter: (unitId, lessonId, sectionId) => {
              const state = get();
              return (
                state.attemptCounters[unitId]?.[lessonId]?.[sectionId] || 0
              );
            },
            resetAttemptCounter: (unitId, lessonId, sectionId) => {
              set((state) => {
                // With Immer, we mutate the draft directly
                if (state.attemptCounters[unitId]?.[lessonId]) {
                  delete state.attemptCounters[unitId][lessonId][sectionId];
                  // Clean up empty nested objects
                  if (
                    Object.keys(state.attemptCounters[unitId][lessonId])
                      .length === 0
                  ) {
                    delete state.attemptCounters[unitId][lessonId];
                  }
                  if (Object.keys(state.attemptCounters[unitId]).length === 0) {
                    delete state.attemptCounters[unitId];
                  }
                }
                // Don't return anything - Immer tracks the mutations
              });
            },
            completeSection: async (
              unitId,
              lessonId,
              sectionId,
              attemptsBeforeSuccess,
              firstCompletionContent
            ) => {
              const currentUnitCompletions = get().completion[unitId] || {};
              const currentLessonCompletions =
                currentUnitCompletions[lessonId] || {};

              const isAlreadyComplete = !!currentLessonCompletions[sectionId];

              if (isAlreadyComplete) {
                console.log(
                  `[ProgressStore] Section ${unitId}/${lessonId}/${sectionId} already complete locally.`
                );
                return;
              }

              // Calculate attemptsBeforeSuccess if not provided
              // If provided, use it; otherwise get from counter and add 1 for current successful attempt
              const finalAttempts =
                attemptsBeforeSuccess !== undefined
                  ? attemptsBeforeSuccess
                  : get().actions.getAttemptCounter(
                      unitId,
                      lessonId,
                      sectionId
                    ) + 1;

              const optimisticTimestamp =
                new Date().toISOString() as IsoTimestamp;

              // Corrected optimistic local update for nested structure
              set((state) => {
                const newCompletion = { ...state.completion }; // Top level copy
                if (!newCompletion[unitId]) {
                  newCompletion[unitId] = {};
                }
                const unitCompletion = { ...newCompletion[unitId] }; // Copy unit level
                if (!unitCompletion[lessonId]) {
                  unitCompletion[lessonId] = {};
                }
                const lessonCompletion = { ...unitCompletion[lessonId] }; // Copy lesson level

                lessonCompletion[sectionId] = optimisticTimestamp; // Update section
                unitCompletion[lessonId] = lessonCompletion;
                newCompletion[unitId] = unitCompletion;

                return {
                  completion: newCompletion,
                  lastSyncError: null,
                };
              });
              console.log(
                `[ProgressStore] Optimistically completed ${unitId}/${lessonId}/${sectionId} locally with ${finalAttempts} attempts.`
              );

              const authState = storeCoordinator.getCurrentAuthState();
              if (!authState.isAuthenticated) {
                console.log(
                  "[ProgressStore] Anonymous user. Local update done."
                );
                return;
              }

              // Ensure actionToSync includes unitId and attemptsBeforeSuccess
              const actionToSync: SectionCompletionInput = {
                unitId,
                lessonId,
                sectionId,
                attemptsBeforeSuccess: finalAttempts,
              };

              // Include firstCompletionContent if provided (and this is first completion)
              if (firstCompletionContent && !isAlreadyComplete) {
                actionToSync.firstCompletionContent = firstCompletionContent;
              }

              if (navigator.onLine) {
                try {
                  console.log(
                    `[ProgressStore] Syncing: ${unitId}/${lessonId}/${sectionId}`
                  );
                  // The API payload for updateUserProgress might only need lessonId and sectionId,
                  // if the server can derive unitId from lessonId (GUID).
                  // Adjust the payload based on what apiService.updateUserProgress expects.
                  // For this example, assuming it takes SectionCompletionInput which now includes unitId.
                  const serverResponseState =
                    await apiService.updateUserProgress(
                      { completions: [actionToSync] } // Send as batch of one
                    );
                  console.log(
                    `[ProgressStore] Synced: ${unitId}/${lessonId}/${sectionId}.`
                  );
                  get().actions.setServerProgress(serverResponseState);
                  // Reset attempt counter after successful sync
                  get().actions.resetAttemptCounter(
                    unitId,
                    lessonId,
                    sectionId
                  );
                } catch (error) {
                  console.error(
                    `[ProgressStore] Sync failed for ${unitId}/${lessonId}/${sectionId}:`,
                    error
                  );
                  get().actions._addToOfflineQueue(actionToSync);
                  set({
                    lastSyncError:
                      error instanceof Error ? error.message : String(error),
                  });
                }
              } else {
                console.log(
                  `[ProgressStore] Offline. Queuing: ${unitId}/${lessonId}/${sectionId}`
                );
                get().actions._addToOfflineQueue(actionToSync);
              }
            },
            setServerProgress: (serverData) => {
              console.log(
                "[ProgressStore] Setting/Merging from server:",
                serverData
              );
              set((state) => {
                // Server data (UserProgressData) should also have the nested structure:
                // { completion: { [unitId]: { [lessonId]: { [sectionId]: timestamp } } } }
                const newCompletionState = JSON.parse(
                  JSON.stringify(state.completion)
                );

                for (const unitIdStr in serverData.completion) {
                  const unitId = unitIdStr as UnitId;
                  if (
                    Object.prototype.hasOwnProperty.call(
                      serverData.completion,
                      unitId
                    )
                  ) {
                    const serverUnitCompletions = serverData.completion[unitId];
                    if (!newCompletionState[unitId])
                      newCompletionState[unitId] = {};

                    for (const lessonIdStr in serverUnitCompletions) {
                      const lessonId = lessonIdStr as LessonId;
                      if (
                        Object.prototype.hasOwnProperty.call(
                          serverUnitCompletions,
                          lessonId
                        )
                      ) {
                        const serverLessonCompletions =
                          serverUnitCompletions[lessonId];
                        if (!newCompletionState[unitId][lessonId])
                          newCompletionState[unitId][lessonId] = {};

                        for (const sectionIdStr in serverLessonCompletions) {
                          const sectionId = sectionIdStr as SectionId;
                          if (
                            Object.prototype.hasOwnProperty.call(
                              serverLessonCompletions,
                              sectionId
                            )
                          ) {
                            // Server is truth for sections it knows about
                            newCompletionState[unitId][lessonId][sectionId] =
                              serverLessonCompletions[sectionId];
                          }
                        }
                      }
                    }
                  }
                }

                // Filter offline queue: remove actions now confirmed by serverData
                const updatedQueue = state.offlineActionQueue.filter(
                  (action) => {
                    const serverUnit = serverData.completion[action.unitId];
                    if (!serverUnit) return true; // Unit not on server, keep action
                    const serverLesson = serverUnit[action.lessonId];
                    if (!serverLesson) return true; // Lesson not on server for this unit, keep action
                    return !(action.sectionId in serverLesson); // If section is now on server, remove from queue
                  }
                );

                return {
                  completion: newCompletionState,
                  offlineActionQueue: updatedQueue,
                  lastSyncError: null, // Sync was successful or merged
                };
              });
              console.log(
                "[ProgressStore] Local state updated with server data."
              );
            },
            processOfflineQueue: async () => {
              const { isSyncing, offlineActionQueue } = get();
              const authState = storeCoordinator.getCurrentAuthState();

              if (
                !authState.isAuthenticated ||
                isSyncing ||
                offlineActionQueue.length === 0 ||
                !navigator.onLine
              ) {
                return;
              }

              set({ isSyncing: true, lastSyncError: null });
              const queueSnapshot = [...offlineActionQueue];

              try {
                // The items in queueSnapshot are SectionCompletionInput, which include unitId
                const serverResponseState = await apiService.updateUserProgress(
                  { completions: queueSnapshot }
                );
                console.log("[ProgressStore] Synced offline queue to server.");
                get().actions.setServerProgress(serverResponseState); // This will also filter the queue

                // Reset attempt counters for successfully synced sections
                queueSnapshot.forEach((syncedItem) => {
                  // Check if this item is confirmed on server
                  const serverUnit =
                    serverResponseState.completion[syncedItem.unitId];
                  if (serverUnit) {
                    const serverLesson = serverUnit[syncedItem.lessonId];
                    if (serverLesson && syncedItem.sectionId in serverLesson) {
                      // Section is confirmed on server, reset its counter
                      get().actions.resetAttemptCounter(
                        syncedItem.unitId,
                        syncedItem.lessonId,
                        syncedItem.sectionId
                      );
                    }
                  }
                });

                // Redundant filter after setServerProgress, but ensures only truly unsynced remain
                // setServerProgress should ideally handle this fully.
                // For safety, or if setServerProgress's queue filter is different:
                set((state) => ({
                  offlineActionQueue: state.offlineActionQueue.filter(
                    (item) =>
                      !queueSnapshot.some(
                        (syncedItem) =>
                          syncedItem.unitId === item.unitId &&
                          syncedItem.lessonId === item.lessonId &&
                          syncedItem.sectionId === item.sectionId
                      )
                  ),
                }));
              } catch (error) {
                console.error(
                  "[ProgressStore] Failed to sync offline queue:",
                  error
                );
                set({
                  lastSyncError:
                    error instanceof Error ? error.message : String(error),
                });
              } finally {
                set({ isSyncing: false });
              }
            },
            isSectionComplete: (unitId, lessonId, sectionId) => {
              const unitCompletions = get().completion[unitId];
              if (!unitCompletions) return false;
              const lessonCompletions = unitCompletions[lessonId];
              if (!lessonCompletions) return false;
              return sectionId in lessonCompletions;
            },
            getCompletedSections: (unitId, lessonId) => {
              const unitCompletions = get().completion[unitId];
              if (!unitCompletions) return EMPTY_COMPLETED_SECTIONS;
              return unitCompletions[lessonId] || EMPTY_COMPLETED_SECTIONS;
            },
            resetLessonProgress: (unitId, lessonId) =>
              set((state) => {
                const newCompletion = { ...state.completion };
                if (newCompletion[unitId]) {
                  const unitCompletion = { ...newCompletion[unitId] };
                  delete unitCompletion[lessonId];
                  if (Object.keys(unitCompletion).length === 0) {
                    delete newCompletion[unitId]; // Clean up empty unit if no lessons left
                  } else {
                    newCompletion[unitId] = unitCompletion;
                  }
                }
                console.warn(
                  `[ProgressStore] Local reset for lesson ${unitId}/${lessonId}.`
                );
                return {
                  completion: newCompletion,
                  offlineActionQueue: state.offlineActionQueue.filter(
                    (act) =>
                      !(act.unitId === unitId && act.lessonId === lessonId)
                  ),
                };
              }),
            resetAllProgress: () => {
              set({
                ...initialProgressData,
                completion: {},
                drafts: {},
                attemptCounters: {},
              }); // Reset completion, drafts, and attempt counters
              console.warn("[ProgressStore] Local reset for all progress.");
            },
            startPenalty: () =>
              set({
                penaltyEndTime:
                  Date.now() + PROGRESS_CONFIG.PENALTY_DURATION_MS,
              }),
            clearPenalty: () => set({ penaltyEndTime: null }),
            extractAnonymousCompletions: () => {
              // Read anonymous progress from localStorage and convert to completions array
              const anonymousProgressKey = `${ANONYMOUS_USER_ID_PLACEHOLDER}_${BASE_PROGRESS_STORE_KEY}`;
              const anonymousProgressRaw =
                localStorage.getItem(anonymousProgressKey);
              const anonymousCompletions: SectionCompletionInput[] = [];

              if (anonymousProgressRaw) {
                try {
                  const anonymousProgressData =
                    JSON.parse(anonymousProgressRaw);
                  const completionData =
                    anonymousProgressData?.state?.completion;
                  const attemptCountersData =
                    anonymousProgressData?.state?.attemptCounters || {};

                  if (completionData) {
                    for (const unitId in completionData) {
                      for (const lessonId in completionData[unitId]) {
                        for (const sectionId in completionData[unitId][
                          lessonId
                        ]) {
                          // Get attempt count from counters if available, default to 1
                          const attemptCount =
                            attemptCountersData[unitId]?.[lessonId]?.[
                              sectionId
                            ] || 1;

                          anonymousCompletions.push({
                            unitId: unitId as UnitId,
                            lessonId: lessonId as LessonId,
                            sectionId: sectionId as SectionId,
                            attemptsBeforeSuccess: attemptCount,
                          });
                        }
                      }
                    }
                  }
                  console.log(
                    `[ProgressStore] Extracted ${anonymousCompletions.length} anonymous completions.`
                  );
                } catch (e) {
                  console.error(
                    "[ProgressStore] Failed to parse anonymous progress",
                    e
                  );
                }
              }

              return anonymousCompletions;
            },
            syncProgressAfterLogin: async (anonymousCompletions) => {
              // Sync anonymous progress with server after login
              let finalProgress: UserProgressData;

              if (anonymousCompletions.length > 0) {
                console.log(
                  `[ProgressStore] Migrating ${anonymousCompletions.length} anonymous completions.`
                );
                finalProgress = await apiService.updateUserProgress({
                  completions: anonymousCompletions,
                });
              } else {
                console.log(
                  "[ProgressStore] No anonymous progress to migrate. Fetching server progress."
                );
                finalProgress = await apiService.getUserProgress();
              }

              // Update local state with server response
              get().actions.setServerProgress(finalProgress);
              console.log("[ProgressStore] Progress synced after login.");

              return finalProgress;
            },
            // Draft management actions
            saveDraft: (unitId, lessonId, sectionId, draft) => {
              set((state) => {
                // With immer, we can mutate the draft state directly
                if (!state.drafts[unitId]) state.drafts[unitId] = {};
                if (!state.drafts[unitId][lessonId])
                  state.drafts[unitId][lessonId] = {};

                state.drafts[unitId][lessonId][sectionId] = {
                  ...state.drafts[unitId][lessonId][sectionId],
                  ...draft,
                  lastModifiedAt: Date.now(),
                };
              });
            },
            getDraft: (unitId, lessonId, sectionId) => {
              const drafts = get().drafts;
              return drafts[unitId]?.[lessonId]?.[sectionId] || null;
            },
            extractAnonymousDrafts: () => {
              // Read anonymous drafts from localStorage
              const anonymousProgressKey = `${ANONYMOUS_USER_ID_PLACEHOLDER}_${BASE_PROGRESS_STORE_KEY}`;
              const anonymousProgressRaw =
                localStorage.getItem(anonymousProgressKey);

              if (anonymousProgressRaw) {
                try {
                  const anonymousProgressData =
                    JSON.parse(anonymousProgressRaw);
                  const drafts = anonymousProgressData?.state?.drafts || {};
                  console.log(
                    `[ProgressStore] Extracted anonymous drafts for ${Object.keys(drafts).length} units.`
                  );
                  return drafts;
                } catch (e) {
                  console.error(
                    "[ProgressStore] Failed to parse anonymous drafts",
                    e
                  );
                }
              }

              return {};
            },
            mergeDraftsAfterLogin: (anonymousDrafts) => {
              // Merge anonymous drafts with current authenticated drafts
              // Strategy: If anonymous draft is "worked on" (isModified), use it
              set((state) => {
                // With immer, we can mutate the draft state directly
                for (const unitIdStr in anonymousDrafts) {
                  const unitId = unitIdStr as UnitId;
                  if (!state.drafts[unitId]) state.drafts[unitId] = {};

                  for (const lessonIdStr in anonymousDrafts[unitId]) {
                    const lessonId = lessonIdStr as LessonId;
                    if (!state.drafts[unitId][lessonId])
                      state.drafts[unitId][lessonId] = {};

                    for (const sectionIdStr in anonymousDrafts[unitId][
                      lessonId
                    ]) {
                      const sectionId = sectionIdStr as SectionId;
                      const anonymousDraft =
                        anonymousDrafts[unitId][lessonId][sectionId];
                      const authenticatedDraft =
                        state.drafts[unitId][lessonId][sectionId];

                      // If anonymous draft is modified, prefer it (user just worked on it)
                      if (anonymousDraft.isModified) {
                        state.drafts[unitId][lessonId][sectionId] =
                          anonymousDraft;
                        console.log(
                          `[ProgressStore] Using anonymous draft for ${unitId}/${lessonId}/${sectionId}`
                        );
                      } else if (!authenticatedDraft) {
                        // If there's no authenticated draft and anonymous isn't modified, still merge it
                        state.drafts[unitId][lessonId][sectionId] =
                          anonymousDraft;
                      }
                      // Otherwise keep authenticated draft
                    }
                  }
                }

                console.log("[ProgressStore] Drafts merged after login.");
              });
            },
            extractAnonymousAttemptCounters: () => {
              // Read anonymous attempt counters from localStorage
              const anonymousProgressKey = `${ANONYMOUS_USER_ID_PLACEHOLDER}_${BASE_PROGRESS_STORE_KEY}`;
              const anonymousProgressRaw =
                localStorage.getItem(anonymousProgressKey);

              if (anonymousProgressRaw) {
                try {
                  const anonymousProgressData =
                    JSON.parse(anonymousProgressRaw);
                  const counters =
                    anonymousProgressData?.state?.attemptCounters || {};
                  console.log(
                    `[ProgressStore] Extracted anonymous attempt counters for ${Object.keys(counters).length} units.`
                  );
                  return counters;
                } catch (e) {
                  console.error(
                    "[ProgressStore] Failed to parse anonymous attempt counters",
                    e
                  );
                }
              }

              return {};
            },
            mergeAttemptCountersAfterLogin: (anonymousCounters) => {
              // Merge anonymous attempt counters with current authenticated counters
              // Strategy: Keep anonymous counters (they are in-progress attempts)
              set((state) => {
                // With immer, we can mutate the state directly
                for (const unitIdStr in anonymousCounters) {
                  const unitId = unitIdStr as UnitId;
                  if (!state.attemptCounters[unitId])
                    state.attemptCounters[unitId] = {};

                  for (const lessonIdStr in anonymousCounters[unitId]) {
                    const lessonId = lessonIdStr as LessonId;
                    if (!state.attemptCounters[unitId][lessonId])
                      state.attemptCounters[unitId][lessonId] = {};

                    for (const sectionIdStr in anonymousCounters[unitId][
                      lessonId
                    ]) {
                      const sectionId = sectionIdStr as SectionId;
                      const anonymousCounter =
                        anonymousCounters[unitId][lessonId][sectionId];
                      const authenticatedCounter =
                        state.attemptCounters[unitId][lessonId][sectionId];

                      // Use whichever counter is higher (more attempts)
                      state.attemptCounters[unitId][lessonId][sectionId] =
                        Math.max(
                          anonymousCounter || 0,
                          authenticatedCounter || 0
                        );
                      console.log(
                        `[ProgressStore] Merged attempt counter for ${unitId}/${lessonId}/${sectionId}: ${state.attemptCounters[unitId][lessonId][sectionId]}`
                      );
                    }
                  }
                }

                console.log(
                  "[ProgressStore] Attempt counters merged after login."
                );
              });
            },
            // Custom reflection draft ID management
            getCurrentCustomReflectionId: () => {
              const state = get();
              if (!state.currentCustomReflectionDraftId) {
                // Generate new ID if none exists
                const newId = crypto.randomUUID() as SectionId;
                set({ currentCustomReflectionDraftId: newId });
                console.log(
                  `[ProgressStore] Started new custom reflection with ID: ${newId}`
                );
                return newId;
              }
              return state.currentCustomReflectionDraftId;
            },
            startNewCustomReflection: () => {
              const newId = crypto.randomUUID() as SectionId;
              set({ currentCustomReflectionDraftId: newId });
              console.log(
                `[ProgressStore] Started new custom reflection with ID: ${newId}`
              );
              return newId;
            },
            clearCustomReflectionDraft: () => {
              const newId = crypto.randomUUID() as SectionId;
              set({ currentCustomReflectionDraftId: newId });
              console.log(
                `[ProgressStore] Cleared custom reflection draft, new ID: ${newId}`
              );
            },
          },
        }),
        {
          name: BASE_PROGRESS_STORE_KEY,
          storage: createJSONStorage(() =>
            createUserSpecificStorage(BASE_PROGRESS_STORE_KEY)
          ),
          partialize: (state) => ({
            completion: state.completion,
            drafts: state.drafts,
            attemptCounters: state.attemptCounters,
            penaltyEndTime: state.penaltyEndTime,
            offlineActionQueue: state.offlineActionQueue,
            lastSyncError: state.lastSyncError,
            currentCustomReflectionDraftId:
              state.currentCustomReflectionDraftId,
          }),
          onRehydrateStorage: () => {
            return (hydratedState, error) => {
              if (error) {
                console.error("[ProgressStore] Error rehydrating:", error);
              } else if (hydratedState) {
                hydratedState.isSyncing = false; // Always reset isSyncing on load
                console.log(
                  "[ProgressStore] Rehydrated. Offline queue:",
                  hydratedState.offlineActionQueue?.length
                );
              }
            };
          },
        }
      )
    ),
    { name: "Progress Store" }
  )
);

// Selectors
export const useProgressActions = () =>
  useProgressStore((state) => state.actions);

export const useCompletedSectionsForLesson = (
  unitId: UnitId | undefined | null,
  lessonId: LessonId | undefined | null
): { [sectionId: SectionId]: IsoTimestamp } =>
  useProgressStore((state) => {
    if (!unitId || !lessonId) return EMPTY_COMPLETED_SECTIONS;
    const unitCompletions = state.completion[unitId];
    if (!unitCompletions) return EMPTY_COMPLETED_SECTIONS;
    return unitCompletions[lessonId] || EMPTY_COMPLETED_SECTIONS;
  });

export const useAllCompletions = () =>
  useProgressStore((state) => state.completion);
// Whole seconds left in the penalty; re-renders every second while active.
export const useRemainingPenaltyTime = (): number => {
  const penaltyEndTime = useProgressStore((state) => state.penaltyEndTime);
  const subscribe = useCallback(
    (onTick: () => void) => {
      if (penaltyEndTime === null || Date.now() >= penaltyEndTime) {
        return () => {};
      }
      const interval = setInterval(() => {
        onTick();
        if (Date.now() >= penaltyEndTime) clearInterval(interval);
      }, 1000);
      return () => clearInterval(interval);
    },
    [penaltyEndTime]
  );
  const getSnapshot = () =>
    penaltyEndTime === null
      ? 0
      : Math.max(0, Math.ceil((penaltyEndTime - Date.now()) / 1000));
  return useSyncExternalStore(subscribe, getSnapshot);
};
export const useIsPenaltyActive = (): boolean => useRemainingPenaltyTime() > 0;
export const useIsSyncing = () => useProgressStore((state) => state.isSyncing);
export const useLastSyncError = () =>
  useProgressStore((state) => state.lastSyncError);
export const useOfflineQueueCount = () =>
  useProgressStore((state) => state.offlineActionQueue.length);
