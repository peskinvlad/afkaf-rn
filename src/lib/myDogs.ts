import { supabase } from './supabase';

// «Мои собаки» = собаки, к которым у меня есть доступ (таблица dog_members):
// и те, что я завёл сам, и те, куда меня добавили совладельцем.
// ЕДИНСТВЕННОЕ место этого запроса: раньше семь экранов искали собаку по
// dogs.owner_id — так совладелец свою общую собаку не увидел бы.
//
// Порядок стабильный: сначала раньше заведённые. «Первая собака» (там, где
// экрану нужна одна) — это fetchMyFirstDog, а не случайная строка.

type DogRow = Record<string, unknown> & { created_at?: string };

export async function fetchMyDogs<T = DogRow>(
  userId: string,
  columns: string,
): Promise<{ data: T[] | null; error: { message: string } | null }> {
  const cols = columns.split(',').map((c) => c.trim()).filter(Boolean);
  if (!cols.includes('created_at')) cols.push('created_at');

  const { data, error } = await supabase
    .from('dog_members')
    .select(`dogs!inner(${cols.join(', ')})`)
    .eq('user_id', userId);

  if (error) return { data: null, error };

  const dogs = ((data ?? []) as unknown as { dogs: DogRow | DogRow[] | null }[])
    .flatMap((row) => (Array.isArray(row.dogs) ? row.dogs : row.dogs ? [row.dogs] : []))
    .sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')));

  return { data: dogs as unknown as T[], error: null };
}

export async function fetchMyFirstDog<T = DogRow>(
  userId: string,
  columns: string,
): Promise<T | null> {
  const { data } = await fetchMyDogs<T>(userId, columns);
  return data?.[0] ?? null;
}
