import { Op, type ModelStatic, type Transaction } from 'sequelize';

const DEFAULT_CHUNK_SIZE = 500;

/**
 * Deletes rows matching `where` from a model that has a self-referencing foreign key (`fkColumn`)
 * without ON DELETE SET NULL / CASCADE (e.g. SQLite with PRAGMA foreign_keys = ON).
 * Nullifies any pointers to the target rows first (including cross-scope references) in chunks.
 */
export async function deleteSelfReferencedSafely(
  model: ModelStatic<any>,
  fkColumn: string,
  where: Record<string, any>,
  chunkSize = DEFAULT_CHUNK_SIZE,
): Promise<number> {
  const execute = async (transaction?: Transaction): Promise<number> => {
    const rows = await model.findAll({
      attributes: ['id'],
      where: where as any,
      transaction,
    });
    const ids = rows
      .map((r: any) => (typeof r.get === 'function' ? r.get('id') : r.id))
      .filter((id: any) => id != null);

    if (ids.length === 0) return 0;

    for (let i = 0; i < ids.length; i += chunkSize) {
      const batch = ids.slice(i, i + chunkSize);
      await model.update(
        { [fkColumn]: null } as any,
        {
          where: { [fkColumn]: { [Op.in]: batch } } as any,
          transaction,
        },
      );
    }

    let deleted = 0;
    for (let i = 0; i < ids.length; i += chunkSize) {
      const batch = ids.slice(i, i + chunkSize);
      deleted += await model.destroy({
        where: { id: { [Op.in]: batch } } as any,
        transaction,
      });
    }

    return deleted;
  };

  if (model.sequelize && typeof model.sequelize.transaction === 'function') {
    return model.sequelize.transaction((t) => execute(t));
  }
  return execute();
}
