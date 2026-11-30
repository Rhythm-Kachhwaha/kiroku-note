export type PaperTemplate = 'blank' | 'lined' | 'grid' | 'dotted' | 'pdf';

export type ToolType =
  | 'pen'
  | 'highlighter'
  | 'eraser'
  | 'text'
  | 'sticky'
  | 'line'
  | 'rect'
  | 'circle'
  | 'arrow'
  | 'lasso'
  | 'ocr'
  | 'pan';

export interface InkPoint {
  x: number;
  y: number;
  pressure?: number;
}

export interface InkStroke {
  id: string;
  tool: 'pen' | 'highlighter' | 'eraser' | 'line' | 'rect' | 'circle' | 'arrow';
  color: string;
  width: number;
  points: InkPoint[];
}

export interface TextBoxItem {
  id: string;
  x: number;
  y: number;
  width: number;
  text: string;
  color: string;
  fontSize: number;
}

export type StickyNoteColor = 'amber' | 'vermilion' | 'aqua' | 'jade' | 'ink';

export interface StickyNoteItem {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  color: StickyNoteColor;
  collapsed?: boolean;
}

export interface NotePage {
  key?: string;
  notebookId: string;
  pageNum: number;
  template: PaperTemplate;
  strokes: InkStroke[];
  textBoxes: TextBoxItem[];
  stickyNotes?: StickyNoteItem[];
  updatedAt: number;
}

export interface Notebook {
  id: string;
  title: string;
  template: PaperTemplate;
  pageCount: number;
  hasPdf?: boolean;
  pdfFilename?: string;
  pdfSize?: number;
  updatedAt: number;
}

export interface NotesHostContext {
  apiClient: any;
  router: any;
}
