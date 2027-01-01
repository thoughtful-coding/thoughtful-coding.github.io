// useReflectionWorkflow: Shared logic for reflection draft workflow
// Used by both lesson ReflectionSection and standalone CustomReflectionEntry

import { useState, useCallback, useEffect } from "react";
import type {
  LessonId,
  SectionId,
  AssessmentLevel,
  ReflectionKind,
} from "../types/data";
import { useAuthStore } from "../stores/authStore";
import * as apiService from "../lib/apiService";
import { ApiError } from "../lib/apiService";
import {
  ReflectionInteractionInput,
  ReflectionVersionItem,
  ErrorCode,
} from "../types/apiServiceTypes";

const QUALIFYING_ASSESSMENTS_FOR_FINAL: AssessmentLevel[] = [
  "achieves",
  "mostly",
];

export interface UseReflectionWorkflowParams {
  lessonId: LessonId;
  sectionId: SectionId;
  /** "prose" grades against the code-free rubric and stops requiring code. */
  reflectionKind: ReflectionKind;
  isTopicPredefined?: boolean;
  isCodePredefined?: boolean;
  isExplanationPredefined?: boolean;
  defaultTopic?: string;
  defaultCode?: string;
  defaultExplanation?: string;
  extraContext?: string;
  onFinalSubmit?: () => void;
}

export interface UseReflectionWorkflowReturn {
  // State
  currentTopic: string;
  currentCode: string;
  currentExplanation: string;
  draftHistory: ReflectionVersionItem[];
  isLoading: boolean;
  isLoadingHistory: boolean;
  fetchError: string | null;
  submitError: string | null;

  // Actions
  setCurrentTopic: (value: string) => void;
  setCurrentCode: (value: string) => void;
  setCurrentExplanation: (value: string) => void;
  handleGetFeedback: () => Promise<void>;
  handleFinalSubmit: () => Promise<void>;
  fetchAndUpdateHistory: () => Promise<void>;

  // Computed
  canAttemptInteraction: boolean;
  canSubmitToJournal: boolean;
  latestAssessment: AssessmentLevel | null;
}

// Newest-first draft history, or a display-ready error message.
const fetchSortedHistory = async (
  lessonId: LessonId,
  sectionId: SectionId
): Promise<{ versions: ReflectionVersionItem[] } | { error: string }> => {
  try {
    const response = await apiService.getReflectionDraftVersions(
      lessonId,
      sectionId
    );
    return {
      versions: response.versions.sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      ),
    };
  } catch (err) {
    console.error("Failed to fetch reflection draft history:", err);
    if (err instanceof ApiError) {
      return { error: `Error loading history: ${err.data.message}` };
    } else if (err instanceof Error) {
      return { error: `Error loading history: ${err.message}` };
    }
    return { error: "An unknown error occurred while loading history." };
  }
};

export function useReflectionWorkflow({
  lessonId,
  sectionId,
  reflectionKind,
  isTopicPredefined = false,
  isCodePredefined = false,
  isExplanationPredefined = false,
  defaultTopic = "",
  defaultCode = "",
  defaultExplanation = "",
  extraContext,
  onFinalSubmit,
}: UseReflectionWorkflowParams): UseReflectionWorkflowReturn {
  const { isAuthenticated } = useAuthStore();

  // Initialize state with defaults
  const [currentTopic, setCurrentTopic] = useState<string>(
    isTopicPredefined ? defaultTopic : ""
  );
  const [currentCode, setCurrentCode] = useState<string>(
    isCodePredefined ? defaultCode : defaultCode || ""
  );
  const [currentExplanation, setCurrentExplanation] = useState<string>(
    isExplanationPredefined ? defaultExplanation : ""
  );

  const [draftHistory, setDraftHistory] = useState<ReflectionVersionItem[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isLoadingHistory, setIsLoadingHistory] = useState<boolean>(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const canFetchHistory = isAuthenticated && !!lessonId && !!sectionId;

  const fetchAndUpdateHistory = useCallback(async () => {
    if (!canFetchHistory) {
      setDraftHistory([]);
      return;
    }
    setIsLoadingHistory(true);
    setFetchError(null);
    const result = await fetchSortedHistory(lessonId, sectionId);
    if ("versions" in result) setDraftHistory(result.versions);
    else setFetchError(result.error);
    setIsLoadingHistory(false);
  }, [canFetchHistory, lessonId, sectionId]);

  // Start loading (or clear) history whenever the fetch target changes.
  const [historyTarget, setHistoryTarget] = useState<{
    lessonId: LessonId;
    sectionId: SectionId;
    canFetchHistory: boolean;
  } | null>(null);
  if (
    !historyTarget ||
    historyTarget.lessonId !== lessonId ||
    historyTarget.sectionId !== sectionId ||
    historyTarget.canFetchHistory !== canFetchHistory
  ) {
    setHistoryTarget({ lessonId, sectionId, canFetchHistory });
    if (canFetchHistory) {
      setIsLoadingHistory(true);
      setFetchError(null);
    } else {
      setDraftHistory([]);
    }
  }

  useEffect(() => {
    if (!canFetchHistory) return;
    const load = async () => {
      const result = await fetchSortedHistory(lessonId, sectionId);
      if ("versions" in result) setDraftHistory(result.versions);
      else setFetchError(result.error);
      setIsLoadingHistory(false);
    };
    load();
  }, [canFetchHistory, lessonId, sectionId]);

  // Populate fields from latest server draft once history loads (recovery after refresh)
  const [populatedFrom, setPopulatedFrom] = useState({
    isLoadingHistory,
    historyLength: draftHistory.length,
  });
  if (
    populatedFrom.isLoadingHistory !== isLoadingHistory ||
    populatedFrom.historyLength !== draftHistory.length
  ) {
    setPopulatedFrom({ isLoadingHistory, historyLength: draftHistory.length });
    if (draftHistory.length > 0 && !isLoadingHistory) {
      const latestDraft = draftHistory[0];

      // Only populate non-predefined fields that are still at defaults
      if (!isTopicPredefined && !currentTopic.trim() && latestDraft.userTopic) {
        setCurrentTopic(latestDraft.userTopic);
      }
      if (
        !isCodePredefined &&
        currentCode === (defaultCode || "") &&
        latestDraft.userCode
      ) {
        setCurrentCode(latestDraft.userCode);
      }
      if (
        !isExplanationPredefined &&
        !currentExplanation.trim() &&
        latestDraft.userExplanation
      ) {
        setCurrentExplanation(latestDraft.userExplanation);
      }
    }
  }

  // Reset fields when defaults change
  const defaults = [
    defaultTopic,
    defaultCode,
    defaultExplanation,
    isTopicPredefined,
    isCodePredefined,
    isExplanationPredefined,
  ];
  const [appliedDefaults, setAppliedDefaults] = useState(defaults);
  if (defaults.some((value, i) => value !== appliedDefaults[i])) {
    setAppliedDefaults(defaults);
    if (isTopicPredefined) setCurrentTopic(defaultTopic);
    setCurrentCode(isCodePredefined ? defaultCode : defaultCode || "");
    if (isExplanationPredefined) setCurrentExplanation(defaultExplanation);
  }

  const handleApiError = useCallback((err: unknown, defaultMessage: string) => {
    if (err instanceof ApiError) {
      const errorCode =
        "errorCode" in err.data ? err.data.errorCode : undefined;
      switch (errorCode) {
        case ErrorCode.RATE_LIMIT_EXCEEDED:
          setSubmitError(
            "You've submitted feedback too frequently. Please wait a moment before trying again."
          );
          break;
        case ErrorCode.AI_SERVICE_UNAVAILABLE:
          setSubmitError(
            "AI service is temporarily unavailable. Please try again later."
          );
          break;
        case ErrorCode.AUTHENTICATION_FAILED:
          setSubmitError("Authentication failed. Please log in again.");
          break;
        case ErrorCode.AUTHORIZATION_FAILED:
          setSubmitError("You don't have permission to perform this action.");
          break;
        default:
          setSubmitError(err.data.message);
      }
    } else if (err instanceof Error) {
      setSubmitError(`${defaultMessage}: ${err.message}`);
    } else {
      setSubmitError(`${defaultMessage}: An unknown error occurred.`);
    }
  }, []);

  const handleGetFeedback = useCallback(async () => {
    if (!isAuthenticated) {
      setSubmitError("User not authenticated.");
      return;
    }

    const finalTopic = (isTopicPredefined ? defaultTopic : currentTopic).trim();
    const finalCode = isCodePredefined ? defaultCode : currentCode;
    const finalExplanation = (
      isExplanationPredefined ? defaultExplanation : currentExplanation
    ).trim();

    const codeMissing = reflectionKind === "code" && !finalCode.trim();
    if (!finalTopic || codeMissing || !finalExplanation) {
      alert("Please ensure topic, code, and explanation have content.");
      return;
    }

    setIsLoading(true);
    setSubmitError(null);
    const submissionData: ReflectionInteractionInput = {
      userTopic: finalTopic,
      isUserTopicPredefined: isTopicPredefined,
      userCode: finalCode,
      isUserCodePredefined: isCodePredefined,
      userExplanation: finalExplanation,
      reflectionKind,
      isFinal: false,
      ...(extraContext && { extraContext }),
    };

    try {
      const newDraftEntry = await apiService.submitReflectionInteraction(
        lessonId,
        sectionId,
        submissionData
      );
      setDraftHistory((prevHistory) =>
        [newDraftEntry, ...prevHistory].sort(
          (a, b) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        )
      );
      alert("Feedback received and draft saved!");
    } catch (err) {
      console.error("Error getting AI feedback:", err);
      handleApiError(err, "Failed to get feedback");
    } finally {
      setIsLoading(false);
    }
  }, [
    isAuthenticated,
    lessonId,
    sectionId,
    currentTopic,
    currentCode,
    currentExplanation,
    isTopicPredefined,
    defaultTopic,
    isCodePredefined,
    defaultCode,
    isExplanationPredefined,
    defaultExplanation,
    reflectionKind,
    extraContext,
    handleApiError,
  ]);

  const handleFinalSubmit = useCallback(async () => {
    if (!isAuthenticated) {
      setSubmitError("User not authenticated.");
      return;
    }

    const latestDraft = draftHistory.length > 0 ? draftHistory[0] : null;
    if (
      !latestDraft ||
      !latestDraft.aiAssessment ||
      !QUALIFYING_ASSESSMENTS_FOR_FINAL.includes(latestDraft.aiAssessment)
    ) {
      alert(
        "Please get feedback first, and ensure the latest assessment is 'achieves' or 'mostly' before final submission."
      );
      return;
    }

    const finalTopic = (isTopicPredefined ? defaultTopic : currentTopic).trim();
    const finalCode = isCodePredefined ? defaultCode : currentCode;
    const finalExplanation = (
      isExplanationPredefined ? defaultExplanation : currentExplanation
    ).trim();

    const codeMissing = reflectionKind === "code" && !finalCode.trim();
    if (!finalTopic || codeMissing || !finalExplanation) {
      alert(
        "Please ensure topic, code, and explanation have content for final submission."
      );
      return;
    }

    setIsLoading(true);
    setSubmitError(null);

    const submissionData: ReflectionInteractionInput = {
      userTopic: finalTopic,
      isUserTopicPredefined: isTopicPredefined,
      userCode: finalCode,
      isUserCodePredefined: isCodePredefined,
      userExplanation: finalExplanation,
      reflectionKind,
      isFinal: true,
      sourceVersionId: latestDraft.versionId,
      ...(extraContext && { extraContext }),
    };

    try {
      const finalEntryResponse = await apiService.submitReflectionInteraction(
        lessonId,
        sectionId,
        submissionData
      );
      alert(
        `Learning entry on ${finalEntryResponse.userTopic} submitted successfully!`
      );

      // Call completion callback if provided
      if (onFinalSubmit) {
        onFinalSubmit();
      }

      // Refresh history to show updated state
      fetchAndUpdateHistory();
    } catch (err) {
      console.error("Error submitting final learning entry:", err);
      handleApiError(err, "Failed to submit final entry");
    } finally {
      setIsLoading(false);
    }
  }, [
    isAuthenticated,
    lessonId,
    sectionId,
    draftHistory,
    currentTopic,
    currentCode,
    currentExplanation,
    isTopicPredefined,
    defaultTopic,
    isCodePredefined,
    defaultCode,
    isExplanationPredefined,
    defaultExplanation,
    reflectionKind,
    extraContext,
    onFinalSubmit,
    fetchAndUpdateHistory,
    handleApiError,
  ]);

  const canAttemptInteraction =
    (isTopicPredefined || !!currentTopic.trim()) &&
    (reflectionKind === "prose" || isCodePredefined || !!currentCode.trim()) &&
    (isExplanationPredefined || !!currentExplanation.trim());

  const latestAssessment =
    draftHistory.length > 0 ? (draftHistory[0].aiAssessment ?? null) : null;
  const canSubmitToJournal =
    draftHistory.length > 0 &&
    !!latestAssessment &&
    QUALIFYING_ASSESSMENTS_FOR_FINAL.includes(latestAssessment);

  return {
    // State
    currentTopic,
    currentCode,
    currentExplanation,
    draftHistory,
    isLoading,
    isLoadingHistory,
    fetchError,
    submitError,

    // Actions
    setCurrentTopic,
    setCurrentCode,
    setCurrentExplanation,
    handleGetFeedback,
    handleFinalSubmit,
    fetchAndUpdateHistory,

    // Computed
    canAttemptInteraction,
    canSubmitToJournal,
    latestAssessment,
  };
}
