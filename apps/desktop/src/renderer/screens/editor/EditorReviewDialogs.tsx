import { useEffect } from 'react';
import {
  SupportingSourceDialog,
  StoryReviewList,
} from '@evidence/desktop-feature-story';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import type { EditorReview } from './useEditorReview';
import type { WorkbenchReading } from './useWorkbenchReading';
import type { WorkbenchTriage } from './useWorkbenchTriage';
import type { WorkbenchSearch } from './useWorkbenchSearch';
import type { EditorPlayback } from './useEditorPlayback';
import type { ReviewNavigation } from './useReviewNavigation';
import type { WorkbenchDiscussions } from './useWorkbenchDiscussions';
import { BusinessQuestionDialog } from './BusinessQuestionDialog';

export function EditorReviewDialogs({
  surfaces,
  state,
  modeling,
  review,
  annotations,
  triage,
  search,
  playback,
  reviews,
  inquiries,
}: {
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  modeling: EditorModeling;
  review: EditorReview;
  annotations: WorkbenchReading;
  triage: WorkbenchTriage;
  search: WorkbenchSearch;
  playback: EditorPlayback;
  reviews: ReviewNavigation;
  inquiries: WorkbenchDiscussions;
}) {
  const { selectedFlowId, tool } = surfaces;
  const { modelActionsBlocked } = modeling;
  const { supportService, supportCredential } = search;
  const { reviewList, questionReturn } = triage;
  const { discussions } = inquiries;
  const question = discussions.active;
  useEffect(() => {
    if (!question) questionReturn.current = undefined;
  }, [question, questionReturn]);
  return (
    <>
      {supportService && supportCredential && (
        <SupportingSourceDialog
          key={JSON.stringify([supportService.id, supportCredential.id])}
          title={supportService.label + ' · ' + supportCredential.label}
          credential={supportCredential}
          onClose={() => search.setSupportSource(undefined)}
          onLocate={({ flowId, stepRef, fieldName }) => {
            const located = playback.locate({
              flowId,
              stepKey: stepRef,
              fieldName,
              source: 'receipt',
              viaLabel: supportService.label + ' · ' + supportCredential.label,
            });
            if (located) annotations.showLocatedStory();
            return located;
          }}
        />
      )}
      {reviewList && (
        <StoryReviewList
          flowId={reviewList.flowId}
          restore={reviewList.restore}
          disputes={state.document.disputes}
          title={reviewList.flowId ? '本故事审阅清单' : '审阅收件箱'}
          items={
            reviewList.flowId
              ? (triage.storyTriage ?? [])
              : [...triage.inbox, ...triage.reviewHistory]
          }
          assumptions={state.document.assumptions ?? []}
          blockedIds={review.blockedAssumptions}
          questions={triage.questionsForList(discussions)}
          onOpenQuestion={(item, anchor) => {
            if (!inquiries.openBusinessQuestion(item)) return false;
            questionReturn.current = {
              flowId: reviewList.flowId,
              restore: anchor,
            };
            triage.setReviewList(undefined);
            return true;
          }}
          busy={modelActionsBlocked}
          onClose={() => triage.setReviewList(undefined)}
          onLocate={(item, anchor) => {
            if (!reviews.openTriageItem(item)) return false;
            triage.reviewAnchor.current = {
              flowId: reviewList.flowId,
              restore: anchor,
            };
            if (reviewList.flowId)
              tool.open({
                source: 'review',
                target: {
                  kind: 'story',
                  flowId: item.flowId,
                  stepRef: item.stepKey,
                },
              });
            triage.setReviewList(undefined);
            return true;
          }}
          onConfirm={
            reviewList.flowId === selectedFlowId
              ? reviews.confirmBatch
              : undefined
          }
        />
      )}
      {question && (
        <BusinessQuestionDialog
          key={JSON.stringify([question.id, question.fingerprint])}
          item={question}
          decision={discussions.activeDecision}
          initialAnswer={discussions.answerDraft}
          initialMeaning={discussions.answerMeaning}
          previous={discussions.previous}
          history={discussions.answerHistory}
          blocked={
            inquiries.discussionBlocked ||
            discussions.activeConflict ||
            !!question.unavailable ||
            (question.kind === 'derived' && !!question.historical)
          }
          conflict={discussions.activeConflict}
          followUpUnavailable={inquiries.followUpUnavailable}
          onRecord={(text, meaning) =>
            inquiries.recordBusinessAnswer(question, text, meaning)
          }
          onDefer={() => inquiries.deferBusinessQuestion(question)}
          onLocate={() =>
            inquiries.locateBusinessQuestion(question, (location) => {
              triage.reviewAnchor.current = questionReturn.current ?? {};
              const entityId =
                question.kind === 'derived'
                  ? question.entityId
                  : question.target.kind === 'object'
                    ? question.target.id
                    : undefined;
              if (!location && !entityId) return;
              tool.open({
                source: 'review',
                target: location
                  ? {
                      kind: 'story',
                      flowId: location.flowId,
                      stepRef: location.stepKey,
                    }
                  : { kind: 'entity', entityId: entityId! },
              });
            })
          }
          canRevise={inquiries.canReviseQuestion(question)}
          onFollowUp={
            review.aiAvailable &&
            !question.unavailable &&
            !(question.kind === 'derived' && question.historical)
              ? async (text, mode, meaning) => {
                  if (
                    !(await inquiries.followUpBusinessQuestion(
                      question,
                      text,
                      mode,
                      meaning,
                    ))
                  )
                    return false;
                  triage.reviewAnchor.current = questionReturn.current ?? {};
                  tool.open({
                    source: 'review',
                    target: { kind: 'conversation' },
                  });
                  return true;
                }
              : undefined
          }
          onConfigureAi={reviews.configureAi}
          onExitToConversation={modeling.focusComposer}
          onClose={(restore = true) => {
            discussions.dismiss();
            const previous = questionReturn.current;
            questionReturn.current = undefined;
            if (restore && previous) triage.setReviewList(previous);
          }}
        />
      )}
    </>
  );
}
