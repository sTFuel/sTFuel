import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * External nodes are managed_nodes rows without a server: sTFuel tracks them,
 * but no Edge Node Manager controls them.
 */
export class AddExternalNodes1798500000000 implements MigrationInterface {
  name = 'AddExternalNodes1798500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "managed_nodes" ALTER COLUMN "serverId" DROP NOT NULL`);
    await queryRunner.query(`ALTER TABLE "managed_nodes" ADD COLUMN "rpcUrl" text`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const [{ count }] = await queryRunner.query(
      `SELECT COUNT(*)::int AS count FROM "managed_nodes" WHERE "serverId" IS NULL`
    );
    if (count > 0) {
      throw new Error(`Cannot revert: ${count} external node(s) exist. Remove them first.`);
    }
    await queryRunner.query(`ALTER TABLE "managed_nodes" DROP COLUMN "rpcUrl"`);
    await queryRunner.query(`ALTER TABLE "managed_nodes" ALTER COLUMN "serverId" SET NOT NULL`);
  }
}
