export interface AudioInput {
  data: Buffer;
  fileName: string;
  mimeType: string;
}

export interface CategoryCatalogEntry {
  name: string;
  subcategories: string[];
}

export interface ExpenseCatalog {
  paymentMethods: string[];
  categories: CategoryCatalogEntry[];
}

export interface ExtractedExpense {
  name: string;
  amount: number;
  currency: string;
  paymentMethodName: string;
  categoryName: string;
  subcategoryName?: string;
  date: string;
}

export interface ExpenseExtractionService {
  readonly maxAudioBytes: number;
  extractExpense(
    audio: AudioInput,
    catalog: ExpenseCatalog,
  ): Promise<ExtractedExpense>;
}
