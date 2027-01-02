import type { DuplicateProducts } from "@/lib/api-client";

/**
 * The same groups as `found`, in the places they had in `before`. An edit can
 * change how alike products are, which would move them to another page while
 * somebody is working on them. New groups follow the one they were found after.
 */
export function keepPlaces(
  before: DuplicateProducts | null,
  found: DuplicateProducts,
): DuplicateProducts {
  if (!before) return found;
  const places = new Map(
    before.groups
      .flatMap(({ products }) => products)
      .map(({ id }, place) => [id, place]),
  );
  const placeOf = (id: string) => places.get(id) ?? places.size;

  let place = -1;
  const groups = found.groups.map((group) => {
    const products = [...group.products].sort(
      (a, b) => placeOf(a.id) - placeOf(b.id),
    );
    const known = placeOf(products[0].id);
    if (known < places.size) place = known;
    return { place, group: { ...group, products } };
  });
  return {
    ...found,
    groups: groups
      .sort((a, b) => a.place - b.place)
      .map(({ group }) => group),
  };
}
