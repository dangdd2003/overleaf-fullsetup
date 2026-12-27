import type { TFunction } from 'i18next'

// Uppy ships English only. This gives the upload dialogs the app's language:
// pass it to `new Uppy({ locale })`, and the dashboard and status bar inherit it.
// `%{…}` placeholders are filled in by Uppy.
export function getUppyLocale(
  t: TFunction,
  strings: Record<string, string> = {}
) {
  return {
    strings: {
      exceedsSize: t('uploader_exceeds_size'),
      aggregateExceedsSize: t('uploader_aggregate_exceeds_size'),
      inferiorSize: t('uploader_inferior_size'),
      youCanOnlyUploadFileTypes: t('uploader_only_file_types'),
      noMoreFilesAllowed: t('uploader_no_more_files'),
      noDuplicates: t('uploader_no_duplicates'),
      failedToUpload: t('uploader_failed_to_upload'),
      noInternetConnection: t('uploader_no_internet'),
      connectedToInternet: t('uploader_connected'),
      emptyFolderAdded: t('uploader_empty_folder'),
      folderAlreadyAdded: t('uploader_folder_already_added'),
      uploading: t('uploading'),
      complete: t('complete'),
      uploadFailed: t('upload_failed'),
      paused: t('uploader_paused'),
      retry: t('retry'),
      cancel: t('cancel'),
      pause: t('uploader_pause'),
      resume: t('uploader_resume'),
      done: t('done'),
      upload: t('upload'),
      retryUpload: t('uploader_retry_upload'),
      cancelUpload: t('uploader_cancel_upload'),
      pauseUpload: t('uploader_pause_upload'),
      resumeUpload: t('uploader_resume_upload'),
      uploadComplete: t('uploader_upload_complete'),
      uploadPaused: t('uploader_upload_paused'),
      showErrorDetails: t('uploader_show_error_details'),
      dataUploadedOfTotal: t('uploader_data_of_total'),
      xTimeLeft: t('uploader_time_left'),
      addMore: t('uploader_add_more'),
      addMoreFiles: t('uploader_add_more_files'),
      addingMoreFiles: t('uploader_adding_more_files'),
      back: t('back'),
      error: t('error'),
      removeFile: t('uploader_remove_file'),
      editFile: t('uploader_edit_file'),
      dropHint: t('uploader_drop_hint'),
      dropPasteFiles: t('uploader_drop_files'),
      browseFiles: t('uploader_browse_files'),
      browseFolders: t('uploader_browse_folders'),
      dashboardTitle: t('uploader_title'),
      youCanOnlyUploadX: {
        0: t('uploader_only_upload_count', { count: 1 }),
        1: t('uploader_only_upload_count', { count: 2 }),
      },
      youHaveToAtLeastSelectX: {
        0: t('uploader_select_at_least', { count: 1 }),
        1: t('uploader_select_at_least', { count: 2 }),
      },
      addBulkFilesFailed: {
        0: t('uploader_add_files_failed', { count: 1 }),
        1: t('uploader_add_files_failed', { count: 2 }),
      },
      xFilesSelected: {
        0: t('uploader_files_selected', { count: 1 }),
        1: t('uploader_files_selected', { count: 2 }),
      },
      uploadingXFiles: {
        0: t('uploader_uploading_files', { count: 1 }),
        1: t('uploader_uploading_files', { count: 2 }),
      },
      processingXFiles: {
        0: t('uploader_processing_files', { count: 1 }),
        1: t('uploader_processing_files', { count: 2 }),
      },
      filesUploadedOfTotal: {
        0: t('uploader_files_of_total', { count: 1 }),
        1: t('uploader_files_of_total', { count: 2 }),
      },
      uploadXFiles: {
        0: t('uploader_upload_files', { count: 1 }),
        1: t('uploader_upload_files', { count: 2 }),
      },
      uploadXNewFiles: {
        0: t('uploader_upload_new_files', { count: 1 }),
        1: t('uploader_upload_new_files', { count: 2 }),
      },
      xMoreFilesAdded: {
        0: t('uploader_more_files_added', { count: 1 }),
        1: t('uploader_more_files_added', { count: 2 }),
      },
      ...strings,
    },
  }
}
