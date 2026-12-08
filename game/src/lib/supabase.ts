import { createClient } from '@supabase/supabase-js';

// The defaults are the production project (the anon key is public by
// design; row-level security is what protects the data). Set
// VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY — e.g. in game/.env.local —
// to develop or test against a separate Supabase project instead of live
// data.
const supabaseUrl: string = import.meta.env.VITE_SUPABASE_URL
    || 'https://jdvgjiklswargnqrqiet.supabase.co';
const supabaseAnonKey: string = import.meta.env.VITE_SUPABASE_ANON_KEY
    || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImpkdmdqaWtsc3dhcmducXJxaWV0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzQzNzY4MTUsImV4cCI6MjA4OTk1MjgxNX0.KuJ0fxtzVaVrApur6r7D5ZW313Qdq1I8XJv70mpHhqw';

export const supabase = createClient(supabaseUrl, supabaseAnonKey);
