import { Controller, Get, Headers, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Min } from 'class-validator';
import { Db } from '../db/db.service';
import { PublicCache } from '../common/cache';
import { coveredCategorySql } from './city-coverage';

/** "hi", "hi-IN", "hi;q=0.9,en" → hi; anything else → en. */
export const pickLanguage = (header?: string): 'en' | 'hi' =>
  /^\s*hi\b/i.test(header ?? '') ? 'hi' : 'en';

class CategoryQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) cityId?: number;
}

@Controller('v1')
export class CatalogController {
  constructor(private readonly db: Db) {}

  @PublicCache(300)
  @Get('cities')
  async cities(@Headers('accept-language') acceptLanguage?: string) {
    const hi = pickLanguage(acceptLanguage) === 'hi';
    const { rows } = await this.db.query(`SELECT id, ${hi ? 'name_hi' : 'name'} AS name, state FROM cities WHERE is_active ORDER BY name`);
    return { items: rows };
  }

  /**
   * Category names come back in the app's language (Accept-Language: en | hi).
   *
   * With `?cityId=`, only the categories that city is open for — Phase H's coverage, read back.
   * Without it the answer is every active category, exactly as before, so nothing that already
   * calls this route changes. A city nobody has configured is open for everything, so adding the
   * parameter cannot narrow an existing deployment by accident.
   *
   * Still publicly cacheable: a different `cityId` is a different URL and therefore a different
   * cache entry, and `Vary: Accept-Language` already keeps one copy per language.
   */
  @PublicCache(300)
  @Get('categories')
  async categories(@Query() q: CategoryQuery, @Headers('accept-language') acceptLanguage?: string) {
    const lang = pickLanguage(acceptLanguage);
    const { rows } = await this.db.query(
      `SELECT id, slug, ${lang === 'hi' ? 'name_hi' : 'name_en'} AS name, icon, default_unit AS "defaultUnit"
         FROM categories WHERE is_active AND ${coveredCategorySql('$1')} ORDER BY sort_order, id`,
      [q.cityId ?? null],
    );
    return { items: rows, language: lang };
  }
}
