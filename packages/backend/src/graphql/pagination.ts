import { ObjectLiteral, SelectQueryBuilder } from 'typeorm';

/**
 * Continues a list after the row with id `after`. The comparison uses the same
 * columns as the ordering, so pages neither repeat nor skip rows.
 */
export function continueAfter<T extends ObjectLiteral>(
  query: SelectQueryBuilder<T>,
  columns: string[],
  direction: 'ASC' | 'DESC',
  after?: string
): SelectQueryBuilder<T> {
  const alias = query.alias;
  const keys = [...columns, 'id'];

  if (after) {
    const table = query.expressionMap.mainAlias!.metadata.tablePath;
    const current = keys.map((key) => `${alias}.${key}`).join(', ');
    const cursor = keys.map((key) => `"${key}"`).join(', ');
    query.andWhere(
      `(${current}) ${direction === 'DESC' ? '<' : '>'} (SELECT ${cursor} FROM "${table}" WHERE "id" = :afterId)`,
      { afterId: parseInt(after, 10) }
    );
  }

  keys.forEach((key) => query.addOrderBy(`${alias}.${key}`, direction));
  return query;
}
