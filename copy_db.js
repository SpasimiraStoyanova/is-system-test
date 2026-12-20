const { createClient } = require('@supabase/supabase-js');

const prodUrl = process.env.PROD_SUPABASE_URL;
const prodKey = process.env.PROD_SUPABASE_ANON_KEY;
const testUrl = process.env.TEST_SUPABASE_URL;
const testKey = process.env.TEST_SUPABASE_ANON_KEY;

if (!prodUrl || !prodKey || !testUrl || !testKey) {
  console.error('Липсват environment променливи: PROD_SUPABASE_URL, PROD_SUPABASE_ANON_KEY, TEST_SUPABASE_URL, TEST_SUPABASE_ANON_KEY.');
  process.exit(1);
}

const prodClient = createClient(prodUrl, prodKey);
const testClient = createClient(testUrl, testKey);

// Списък с таблици за импорт.
const tablesToCopy = ['Номенклатура', 'bom', 'marshruti', 'sklad_bufferi'];

async function copyData() {
  for (const table of tablesToCopy) {
    console.log(`\nВзимане на данни от реалната база за таблица: ${table}...`);
    const { data, error } = await prodClient.from(table).select('*').limit(100000);
    if (error) {
      console.error(`Грешка при извличане от ${table}:`, error);
      continue;
    }

    console.log(`Извлечени ${data.length} реда. Започва импорт в тестовата база...`);

    if (data.length > 0) {
      const { error: insErr } = await testClient.from(table).insert(data);
      if (insErr) {
        console.error(`Грешка при импортиране в ${table}:`, insErr);
      } else {
        console.log(`УСПЕШНО импортирана таблица: ${table}`);
      }
    }
  }
}

copyData();
