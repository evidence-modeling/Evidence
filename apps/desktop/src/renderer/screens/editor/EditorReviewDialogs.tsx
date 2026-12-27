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
}) {
  const { selectedFlowId, tool, showDeliveryWorkspace } = surfaces;
  const { modelActionsBlocked } = modeling;
  const { supportService, supportCredential } = search;
  const { reviewList } = triage;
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
          questions={
            reviewList.flowId
              ? review.questions.filter(
                  ({ flowId }) => flowId === reviewList.flowId,
                )
              : review.questions
          }
          onVerifyQuestion={review.verifyQuestion}
          onLocateQuestion={(item, anchor) => {
            const flow = state.flows.find(
              ({ flowId }) => flowId === item.flowId,
            );
            const step = flow?.steps.find(
              ({ storyId, stepId, sequence }) =>
                storyId === item.storyId &&
                stepId === item.stepId &&
                sequence === item.sequence,
            );
            if (
              !flow ||
              !step ||
              !playback.locate({
                flowId: flow.flowId,
                stepKey: step.ref,
                fieldName: item.fieldName,
                source: 'receipt',
              })
            )
              return false;
            triage.reviewAnchor.current = {
              flowId: reviewList.flowId,
              restore: anchor,
            };
            if (reviewList.flowId)
              tool.open({
                source: 'review',
                target: {
                  kind: 'story',
                  flowId: flow.flowId,
                  stepRef: step.ref,
                  fieldName: item.fieldName,
                },
              });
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
    </>
  );
}
