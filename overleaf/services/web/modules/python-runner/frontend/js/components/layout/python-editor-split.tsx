import { Panel, PanelGroup } from 'react-resizable-panels'
import getMeta from '@/utils/meta'
import { VerticalResizeHandle } from '@/features/ide-react/components/resize/vertical-resize-handle'
import { useEditorOpenDocContext } from '@/features/ide-react/context/editor-open-doc-context'
import SourceEditor from '@/features/source-editor/components/source-editor'
import PythonOutputPane from '../editor/python/python-output-pane'
import '../../../stylesheets/python-runner.scss'

// Upstream's editor.tsx renders this instead of SourceEditor for .py files
export function PythonEditorSplit() {
  const { currentDocumentId } = useEditorOpenDocContext()

  // Access belongs to an account, so link-sharing visitors just get the editor
  if (!currentDocumentId || !getMeta('ol-user_id')) return <SourceEditor />

  return (
    <PanelGroup
      autoSaveId="ide-redesign-editor-python-output"
      direction="vertical"
    >
      <Panel id="ide-redesign-panel-python-source" order={1}>
        <SourceEditor />
      </Panel>
      <VerticalResizeHandle id="ide-redesign-editor-python-output" />
      <Panel
        id="ide-redesign-panel-python-output"
        order={2}
        defaultSize={35}
        minSize={10}
      >
        <PythonOutputPane docId={currentDocumentId} />
      </Panel>
    </PanelGroup>
  )
}
