const { createClient } = require('@supabase/supabase-js');
require('dotenv').config();

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_KEY;

if (!supabaseUrl || !supabaseKey) {
  console.error("CRITICAL: Missing Supabase environment credentials (SUPABASE_URL, SUPABASE_KEY). Please configure your .env file.");
}

const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: {
    persistSession: false // Node server doesn't need to persist user sessions client-side
  }
});

module.exports = {
  supabase
};
