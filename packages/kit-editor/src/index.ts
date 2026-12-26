/**
 * @kition/kit-editor: build a kit's embedded editor (the Kition kit platform's kit editors, docs/platform/kits/ui.md). The host connection
 * (`connectHost`) and document session (`useKitSession`), the engine client, canvas, and engine
 * tools, and shared components styled with the host's theme. Import `@kition/kit-editor/styles.css`
 * once. The shared components come from Kition Tessera (`@kition/tessera/ui`) and are re-exported
 * here under the same names.
 */
export { connectHost, applyTheme, isMac, type HostConnection, type InitializeParams, type KitManifestExport, type KitTheme } from './host'
export { createFilesClient, FILE_CHUNK_BYTES, type KitBytesToSave, type KitEngineOutput, type KitFilesClient, type KitPickedBytes } from './files'
export { createHostActionsClient, isHostActionUnavailable, KitHostActionUnavailable, type KitConvertedPdf, type KitHostActionsClient, type KitIdentity, type KitPolicy, type KitPrintJob, type KitScannedImage, type KitSignature } from './hostActions'
export { KITION_HOST_ACTIONS, hostRequestErrorReason, type KitDigestHash, type KitDuplex, type KitionHostActionId, type KitPrinter, type KitPrinterOptions, type KitScanner, type KitScanParams } from '@kition/kit-ui-protocol'
export { fileParams, isFileNode, outputsOf, pickFileParam, runWithFiles, type KitChosenFile, type KitFileEngine, type KitFileParam } from './fileParams'
export { fileErrorReason, type KitFileErrorReason, type KitFileStat, type KitFilesPickParams, type KitFilesRevealParams } from '@kition/kit-ui-protocol'
export { pageFonts, resourceAddress, type PageFont } from './pageFonts'
export { useKitSession, type KitSessionOptions } from './useKitSession'
export { createStrings, type Catalog } from './strings'
export { TextSink } from './TextSink'
export { CommandDialog, needsParams, type CommandDialogOptions } from './CommandDialog'
export { PreviewDialog, type PreviewDialogPreview, type PreviewDialogProps, type PreviewStatus } from '@kition/tessera/ui'
export {
  Button,
  ColorGrid,
  ContextMenu,
  Dialog,
  ICON_STROKE,
  IconButton,
  LineMoreLabelContext,
  MenuButton,
  MenuItem,
  MenuSeparator,
  OverflowStrip,
  PALETTE_COLORS,
  Panel,
  RibbonButton,
  RibbonGroup,
  RibbonItem,
  RibbonPresentationContext,
  RibbonRow,
  RibbonStack,
  STANDARD_COLORS,
  StatusBar,
  StatusSpacer,
  TableSizePicker,
  Toaster,
  ZoomControl,
  lineSize,
  menuKeyDown,
  overflowOf,
  toast,
  type ContextMenuPoint,
  type RibbonButtonProps,
  type RibbonPresentation,
} from '@kition/tessera/ui'
export { DRAWING_SHAPES, DRAWING_WARPS, DRAWING_WEIGHTS, DrawingFormatGroup, DrawingInsertGroup, DrawingWarpMenu } from './drawing'
export { INK_TOOLS, INK_WEIGHTS, InkGroup, type DrawState } from './ink'
export { CHART_FORMATS, CHART_KINDS, CHART_MARKERS, ChartAxisDialog, ChartDataDialog, ChartDesignGroups, ChartInsertMenu, ChartSeriesDialog, labelPositions, linesOf, useChartSpec, type ChartAxis, type ChartFormat, type ChartSpec } from './chart'
export { NumberField, type NumberFieldProps } from '@kition/tessera/ui'
export { BarChart, LineChart, PieChart, useAutoSize, type AutoSize, type BarChartProps, type ChartHeight, type LineChartProps, type PieChartProps, type ToastId, type ToastLevel, type ToastOptions } from '@kition/tessera/ui'
// Forms, overlays, and app controls, for kit editors with their own screens (Table's grid and dialogs).
export {
  Badge,
  Card,
  CardContent,
  CardHeader,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  // kit-editor's CommandItem runs an engine command from a menu; Tessera's searchable list item is this.
  CommandItem as CommandListItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
  ConfirmProvider,
  Disclosure,
  Field,
  Modal,
  ModalBody,
  ModalClose,
  ModalCloseButton,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTrigger,
  PasswordInput,
  Popover,
  PopoverAnchor,
  PopoverClose,
  PopoverContent,
  PopoverTrigger,
  Select,
  Sheet,
  Spinner,
  Switch,
  TextInput,
  Textarea,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  useConfirm,
  useDialogFocus,
  useDismissableLayer,
  useMediaQuery,
  type ButtonVariant,
  type ConfirmFn,
  type ConfirmOptions,
  type ControlSize,
  type ModalContentProps,
  type SheetProps,
  type TesseraButtonProps,
} from '@kition/tessera/ui'
export { BarSeparator, Checkbox, Choice, Hint, Segmented, type CheckboxProps, type ChoiceProps, type Segment, type SegmentedProps } from '@kition/tessera/ui'
/** The workspace frame tree's functions (`workspaceTree.closePanel`, `workspaceTree.validateTree`, …). */
export * as workspaceTree from './workspaceTree'
export type { WorkspaceNode, WorkspaceSize, WorkspaceSplit, WorkspaceTabs } from './workspaceTree'
export { WorkspaceLayout, type WorkspaceLayoutProps, type WorkspacePanel } from '@kition/tessera/ui'
export { DockArea, dockHeights, type DockAreaHandle, type DockAreaProps, type DockGroup, type DockSizing, type DockTab } from '@kition/tessera/ui'
export { FloatingPanels, automaticFloatingPosition, clampFloatingRect, resizeFloatingRect, type FloatingEdge, type FloatingPanel, type FloatingPanelsProps, type FloatingRect, type FloatingSize } from '@kition/tessera/ui'
export { EyeButton, PanelFooter, RenameField, Thumbnail, deviceScale, type EyeSweep, type ThumbnailImage } from '@kition/tessera/ui'
export { useWorkspaces, workspaceSlug, WORKSPACE_ACTIONS, type SavedWorkspace, type WorkspacePrefs, type Workspaces, type WorkspacesOptions } from '@kition/tessera/ui'
export { kitStoreKey, readKitStore, removeKitStore, storedBytes, useKitStore, writeKitStore, type KitStoreOptions, type KitStoreWrite } from '@kition/tessera/ui'
export { Histogram, rankScale, smoothHistogram, type HistogramProps } from '@kition/tessera/ui'
export { TimecodeField, formatTimecode, parseTimecode, type TimecodeFieldProps } from '@kition/tessera/ui'
export { TransportBar, type TransportButton } from '@kition/tessera/ui'
export { LevelMeter, meterFraction, meterLayout, type LevelMeterHandle, type LevelMeterProps, type MeterBox, type MeterLayout } from '@kition/tessera/ui'
export { KeyframeLane, type Keyframe, type KeyframeLaneProps } from '@kition/tessera/ui'
export { colorCss, rgbColor, type Color, type ColorBase } from './color'
export { ColorPicker, parseHex, rgbToHex, type ColorPickerProps, type RGB } from '@kition/tessera/ui'
export { CurveEditor, RGB_IDENTITY, addCurvePoint, hitCurvePoint, moveCurvePoint, removeCurvePoint, sampleCurve, sortCurve, type CurveEditorProps, type CurveKind, type CurvePoint } from '@kition/tessera/ui'
export { ColorWheel, lightnessAt, wheelRadius, wheelValueAt, type ColorWheelProps } from '@kition/tessera/ui'
export { GradientSlider, SLIDER_GRADIENTS, sliderFraction, sliderValueAt, type GradientSliderProps } from '@kition/tessera/ui'
export type { DragPhase } from '@kition/tessera/ui'
export { EditorFrame, useFrameDisplay, useFrameMode, type EditorFrameProps, type KitFrameKey, type KitShortcutRow } from './frame/EditorFrame'
// KitCommon 1.0 (docs/platform/sets/common.md): the shared actions, connected to the kit's commands and the host.
export { ExportButton, exportFields, exportParams, exportedFiles, parameterFormats, useExport, type ExportController, type ExportJobReport, type ExportOptions, type ExportProgress, type ExportRun, type ExportScopeOption, type ExportedFile } from './useExport'
export { SHARED_KEYS, cededKeys, keyEventOf, ownKeyCommands, sharedShortcutLabel, type KitOwnKey, type SharedKey } from './sharedKeys'
export { fileMenu, fileTab, usePrint, type FileMenuOptions, type SaveCopyOptions, type FileMenuRow } from './fileMenu'
export { CommandPalette, FACT_LABELS, SHARED_LABELS, ShortcutsDialog, useFrameFind, useFramePalette, useFrameShortcuts, clipboardItems, paletteMatches, propertiesOf, shortcutGroups, shortcutsFound, findInNames, renameMatch, useFind, useProperties, type ClipboardRow, type ClipboardRows, type FindAnswer, type FindController, type FindNamedObject, type FindNames, type FindOptionsOfKit, type FindState, type FrameKey, type PropertiesController, type PropertiesOptions } from './shellHabits'
export { MentionPicker, mentionAt, mentionSuggestions, mentionsFor, type MentionPickerProps, type TypedMention } from './mentions'
export { ExportDialog, FindBar, PropertiesDialog, parseZoomPercent, formatBytes, type ExportDialogLabels, type ExportDialogProps, type ExportField, type ExportFormat, type ExportPreview, type ExportScope, type ExportState, type ExportValue, type FindBarLabels, type FindBarProps, type FindOptions, type PropertiesDialogLabels, type PropertiesDialogProps, type PropertiesFact, type PropertiesField, type ZoomControlProps } from '@kition/tessera/ui'
export type { DisplayModeState } from './frame/useFrameLayout'
export { catalogTabs, commandMenuTabs, tabUiId, type FrameTab, type MenuAction, type MenuTabOptions, type MenuTree } from './frame/menus'
export { CLASSIC_MIN_WIDTH, DISPLAY_MODES, modeStorageKey, type DisplayMode } from './frame/modes'
export { catalogMenuTree, type CatalogMenu, type CatalogNode } from './catalogMenus'
export type { MenuRow } from './uiCatalog'
export { KitCanvas, type KitCanvasHandle, type KitCanvasView, type KitEdgePast, type KitEdgeScroll, type KitWheelPan } from './engine/KitCanvas'
export { canvasColor, useEngineBackdrop, type EngineBackdropOptions } from './engine/backdrop'
export { KitEngine, type KitEngineInfo, type KitEngineSchema, type KitFonts, type KitLiveStep } from './engine/kitEngine'
export { useEngineTools, type EngineToolAnswers, type EngineToolCaret, type EngineToolChoice, type EngineToolInfo, type EngineToolResponse } from './engine/engineTools'
export { MAX_CLICKS, WHEEL_NOTCH_ZOOM, defaultWheelZoom, wheelNotches, type KitWheelZoom } from './engine/KitCanvas'
export {
  DEFAULT_OVERLAY_STYLE,
  drawEngineOverlays,
  drawOverlayInStyle,
  overlayCss,
  overlayStyle,
  overlaysAnimate,
  type EngineOverlay,
  type OverlayDrawContext,
  type OverlayDrawer,
  type OverlayRgba,
  type OverlayStyle,
  type OverlayStylePatch,
} from './engine/engineOverlays'
export { HAND_TOOL, ZOOM_TOOL, dragRect, type KitGesture, type KitOverlay, type KitPointer, type KitTool, type KitToolContext } from './engine/kitTools'
export type { KitCommand, KitModuleManifest, KitModuleRuntime } from './engine/kitModule'
export type { RasterDecoration, RasterPane, RasterPins, RasterRect, RasterView, RasterViewportStats } from './engine/rasterViewport'
export { viewPanes } from './engine/rasterViewport'
export { stackDecorations } from './engine/decorations'
export { FileChangedError, isFileChangedError } from './engine/useKitDocument'
export { deleteCheckpoint, listCheckpoints, readCheckpoint, readViewState, updateCheckpoint, writeViewState } from './engine/kdmState'
export type { KitCheckpoint, KitCheckpointRequest, KitCheckpoints, KitHost, KitStoredKdmState, KitViewState, KitViewStates, KitWrittenKdmState } from './engine/kitHost'
export { CHECKPOINT_DESCRIPTION_LIMIT, CHECKPOINT_ERROR_REASONS, CHECKPOINT_LABEL_LIMIT, CHECKPOINT_LIST_LIMIT, KIT_CHECKPOINT_ORIGIN, VIEW_STATE_BYTES_LIMIT, VIEW_STATE_ERROR_REASONS, VIEW_STATE_JSON_LIMIT, historyErrorReason } from '@kition/kit-ui-protocol'
export type { KitCheckpointErrorReason, KitViewStateErrorReason } from '@kition/kit-ui-protocol'
export type { KitChange, KitDataProblem, KitDocumentOptions, KitRefresh, KitRepaint, KitRepaints, KitRunOptions } from './engine/useKitDocument'
export { RESERVED_SHORTCUTS, bindableShortcut, commandForShortcut, commandShortcuts, shortcutMatches, type CtrlShortcuts } from './engine/kitShortcuts'
export { oneInFlight } from './oneInFlight'
export { kitLeases, leaseHeldByOther, scopesCollide, useLease, useLeases, withObjectLease, type KitLease, type KitLeases, type LeaseOptions, type LeaseOutcome, type LeasePermission } from './lease'
export { useHistoryAuthors } from './historyAuthors'
export type { KitHistoryAuthor } from '@kition/kit-ui-protocol'
export { CollaborationMarks, CollaborationOverlay, type CollaborationLocate } from './CollaborationOverlay'
export { colourOf, personColor, PERSON_COLORS, type KitPresenceRange } from '@kition/kit-ui-protocol'
export { drawPresence, kitPresence, peerColor, remoteCarets, remoteSelections, usePresence, useRemoteCarets, useRemoteSelections, PRESENCE_INTERVAL_MS, type KitPeerPresence, type KitPresence, type KitPresenceCaret, type KitPresenceStore, type PresenceRect, type RemoteCaret, type RemoteSelection } from './presence'
export { commentMarkers, useCommentAnchors, type CommentAnchorsOptions, type CommentMarkerPlace, type CommentMarkerRect } from './useCommentAnchors'
export { CommentSelectionButton, CommentsButton, orphansOf, threadsOf, useComments, useFrameComments, type CommentAnchor, type CommentMention, type CommentPlaceRefused, type CommentSuggest, type CommentsController, type CommentsOptions, type KitCommentData, type KitCommentThreadData, type MentioningPanelProps, type MentioningThreadProps, type SearchPeople } from './useComments'
export {
  CommentComposer,
  CommentMarker,
  CommentsPanel,
  CommentThread,
  formatCommentTime,
  type CommentComposerProps,
  type CommentData,
  type CommentFilter,
  type CommentLabels,
  type CommentMarkerProps,
  type CommentPerson,
  type CommentsPanelProps,
  type CommentThreadData,
  type CommentThreadProps,
} from '@kition/tessera/ui'
export { READ_ONLY_REASON, READ_ONLY_RULES, ReadOnlyError, editsDocument, isReadOnlyError } from './engine/readOnly'
export {
  KIT_UI_CATALOGS,
  SHARED_STRING_KEYS,
  createKitStrings,
  useKitEditorState,
  KitEditorProvider,
  useKitEditor,
  useKitTools,
  useReadOnly,
  CommandButton,
  ToolButton,
  RibbonMenu,
  CommandItem,
  CommandTab,
  commandGroups,
  commandsOfGroup,
  CommandGroupButtons,
  commandMenus,
  KitDocumentCanvas,
  SubMenu,
  ToolRail,
  EngineToolRail,
  PanelSection,
  type RailTool,
  type KitReport,
  type KitEditorOptions,
  type ZoomControlOptions,
  type KitHistory,
  base64,
  PICTURE_TYPES,
  useHostPick,
  useEngineQuery,
  type KitEditor,
  type KitSession,
  type KitTools,
  type Strings,
  HistoryButtons,
} from './editor'
export { loadPhrases, parsePhrases, parseRustPhrases, catalogNames, withPhrases, type Phrases } from './phrases'
export { COMMAND_FALLBACK_ICON, commandIcon, registerCommandIcons, toolIcon } from './toolIcons'
export { AUTOSAVE_MS, autosaveSwitch, type AutosaveOptions } from './frame/Autosave'
export type { AgentAttachments, ReadAgentAttachments } from './agentAttachments'
export { ASSET_REF_PREFIX, assetHashOf, assetRef, assetUrl, getAsset, hostKeepsAssets, putAsset, putAssetRef } from './assets'
export { documentAssetHashes, holdNewDialog, instantiatedName, instantiateTemplate, isTemplateService, KitTemplateError, listTemplates, newDocumentFlow, openTemplate, packTemplate, saveAsTemplate, scanAssetHashes, templateAssetStore, templateFormatOf, templateGestureAllowed, templateNow, unpackTemplatePackage, type InstantiateTemplateOptions, type KitInstantiatedTemplate, type KitManifestFormat, type KitPackageObject, type KitTemplateAssetRef, type KitTemplateEngine, type KitTemplateHost, type KitTemplatePackage, type KitTemplateService } from './templates'
export { templateGroups, useTemplates, type TemplateGroup, type TemplatesController } from './useTemplates'
export { isTemplateThumbnail, parseTemplate, parseTemplateList, TEMPLATE_LIST_LIMIT, type KitTemplate, type KitTemplateEntry, type KitTemplateErrorReason, type KitTemplateList } from '@kition/kit-ui-protocol'
export { guardFileDrops, pasteFromMenu, readClipboard, rememberPastePlace, type KitClipboard } from './paste'
export { createLinkReporter, LINKS_REPORT_MS, type LinkReporter } from './links'
/** Tessera Icons, for kits that take everything from kit-editor (`TesseraIcons.StarIcon`); bundlers keep only the icons used. */
export * as TesseraIcons from '@kition/tessera/icons/react'
/** The type of an icon prop: Tessera's icons, or another set's with the same props. */
export type { IconComponent, IconProps } from '@kition/tessera/icons/react'
export { defineKitUi, type KitUiDeclaration, type KitUiItem } from './uiCatalog'
export { KitElement, useUi } from './uiContext'
export { HostButtons, HOST_ICONS } from './HostButtons'
export { brandTokens, contrast, type KitBrand } from './brand'
export type { UiConfig, UiState } from './uiConfig'
export type { UiStore } from './uiStore'
export type { KitUiElement, KitUiHostButton, KitUiConfig, KitView } from '@kition/kit-ui-protocol'
export { isOpenableUrl, openErrorReason, parseDescribedFile, type KitDescribedFile, type KitLink, type KitLinkKind, type KitLinkRef, type KitOpenErrorReason, type KitOpenParams, type KitOpenResult } from '@kition/kit-ui-protocol'
