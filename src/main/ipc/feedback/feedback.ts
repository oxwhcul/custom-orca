import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type {
  FeedbackSubmitArgs,
  FeedbackSubmitResult
} from '../../../shared/feedback/feedback-submit-contract'
import type { FeedbackDiagnosticBundleAttachment, FeedbackSubmissionType } from './feedback-request'

type InternalFeedbackSubmitArgs = FeedbackSubmitArgs & {
  submissionType?: FeedbackSubmissionType
  diagnosticBundle?: FeedbackDiagnosticBundleAttachment
  feedbackWithoutDiagnosticBundle?: string
}

// Submission is disabled in this build: nothing is sent anywhere.
export async function submitFeedback(
  _args: InternalFeedbackSubmitArgs
): Promise<FeedbackSubmitResult> {
  return { ok: false, status: null, error: 'Sending reports is disabled in this build.' }
}

export function registerFeedbackHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  if (ipc === ipcMain) {
    ipcMain.removeHandler('feedback:submit')
  }
  ipc.handle('feedback:submit', (_event, args: FeedbackSubmitArgs) => submitFeedback(args))
}
