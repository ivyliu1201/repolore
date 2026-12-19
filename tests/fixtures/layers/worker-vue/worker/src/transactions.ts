import { createClient } from '@supabase/supabase-js';
export const transactions = (url, key) => createClient(url, key).from('transactions');
