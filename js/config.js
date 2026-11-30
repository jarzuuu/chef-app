// =====================================================================
// CHEF — konfiguracja. Uzupełnij DWIE wartości z Supabase.
// Gdzie je znaleźć: projekt w Supabase → przycisk „Connect” na górze
// (albo Project Settings → API Keys i Project Settings → Data API).
// Klucz „publishable” / „anon” jest PUBLICZNY z założenia — dane chroni RLS.
// NIGDY nie wklejaj tu klucza „secret” / „service_role”.
// =====================================================================

export const SUPABASE_URL = 'https://qrgusikwwdsbmmpktkie.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_2dN1Ddyy-HLc3GDQ6S1tiw_qHLfM3Mz';

// Tabele synchronizowane z serwerem (wszystkie mają household_id)
export const SYNC_TABLES = [
  'categories',
  'shop_layouts',
  'products',
  'recipes',
  'meal_plan',
  'shopping_items',
];

export const APP_VERSION = '0.2.0';
