import { useEffect } from 'react';
import {
  ReadStoryPermissionsView,
  SupportingSourceDialog,
  StoryReviewList,
} from '@evidence/desktop-feature-story';
import { Button, WorkbenchDialog } from '@evidence/desktop-ui-kit';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import type { EditorReview } from './useEditorReview';
import type { WorkbenchDelivery } from './useWorkbenchDelivery';
import type { WorkbenchReading } from './useWorkbenchReading';
import type { WorkbenchTriage } from './useWorkbenchTriage';
import type { WorkbenchSearch } from './useWorkbenchSearch';
import type { EditorPlayback } from './useEditorPlayback';
import type { ReviewNavigation } from './useReviewNavigation';
import type { WorkbenchReturn } from './useWorkbenchReturn';
import type { WorkbenchDiscussions } from './useWorkbenchDiscussions';
import { BusinessQuestionDialog } from './BusinessQuestionDialog';

export function EditorReviewDialogs({
  surfaces,
  state,
  modeling,
  review,
  hub,
  annotations,
  triage,
  search,
  playback,
  reviews,
  returnPath,
  inquiries,
}: {
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  modeling: EditorModeling;
  review: EditorReview;
  hub: WorkbenchDelivery;
  annotations: WorkbenchReading;
  triage: WorkbenchTriage;
  search: WorkbenchSearch;
  playback: EditorPlayback;
  reviews: ReviewNavigation;
  returnPath: WorkbenchReturn;
  inquiries: WorkbenchDiscussions;
}) {
  const { selectedFlowId, tool, showDeliveryWorkspace } = surfaces;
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
      {search.readStory && (
        <WorkbenchDialog
          size="lg"
          open
          busy={false}
          title="查阅权限"
          description={search.readStory.title}
          onClose={() => {
            search.setReadStoryId(undefined);
            if (returnPath.target?.kind === 'read') returnPath.returnToTool();
          }}
        >
          {returnPath.target?.kind === 'read' && (
            <Button
              variant="outline"
              size="xs"
              onClick={() => {
                search.setReadStoryId(undefined);
                returnPath.returnToTool();
              }}
            >
              {tool.label}
            </Button>
          )}
          <ReadStoryPermissionsView
            story={search.readStory}
            selectedStepRef={
              returnPath.target?.kind === 'read'
                ? returnPath.target.stepKey
                : undefined
            }
            graph={state.graph}
            routes={hub.currentAnalysis?.reviewRoutes}
            readBindings={hub.currentAnalysis?.readBindings}
            onEditPermissions={(target) => {
              search.setReadStoryId(undefined);
              hub.setDeliveryTarget(target);
              hub.setDeliveryTab('openapi');
              showDeliveryWorkspace();
            }}
          />
        </WorkbenchDialog>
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
          blocked={inquiries.discussionBlocked || discussions.activeConflict}
          conflict={discussions.activeConflict}
          followUpUnavailable={inquiries.followUpUnavailable}
          onRecord={(text) => inquiries.recordBusinessAnswer(question, text)}
          onDefer={() => inquiries.deferBusinessQuestion(question)}
          onLocate={() => inquiries.locateBusinessQuestion(question)}
          onFollowUp={(text) =>
            inquiries.followUpBusinessQuestion(question, text)
          }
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
