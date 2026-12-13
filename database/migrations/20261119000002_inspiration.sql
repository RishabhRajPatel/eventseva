-- migrate:up
-- Pictures of other people's weddings.
--
-- Before a customer can say what they want, they usually have to see it: a mandap, a stage, a way
-- of seating two hundred people. That browsing has nowhere to live today, and it is the step that
-- comes before search — somebody who has seen a theme they like searches very differently from
-- somebody starting at a list of vendors.
--
-- Content is written by admins and read by everyone, so the two sides are kept apart: `is_published`
-- decides what the public query returns, and nothing in the customer-facing path can set it.

CREATE TABLE inspiration_categories (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key        text NOT NULL UNIQUE CHECK (key ~ '^[a-z][a-z0-9_]{1,30}$'),
  name_en    text NOT NULL CHECK (length(btrim(name_en)) BETWEEN 1 AND 60),
  name_hi    text NOT NULL CHECK (length(btrim(name_hi)) BETWEEN 1 AND 60),
  sort_order integer NOT NULL DEFAULT 0,
  is_active  boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE inspiration_categories IS 'Headings for the inspiration gallery (mandap, stage, lighting …). Both languages, because the apps are bilingual.';

CREATE TABLE inspiration_items (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id uuid NOT NULL REFERENCES inspiration_categories(id) ON DELETE RESTRICT,
  title       text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  description text CHECK (description IS NULL OR length(description) <= 1000),
  -- The picture, stored the way every other image here is: the store's id plus what is needed to
  -- lay it out before it loads. No URL is kept, so moving store or CDN changes nothing in this table.
  public_id   text NOT NULL CHECK (length(public_id) BETWEEN 1 AND 255),
  width       integer NOT NULL CHECK (width BETWEEN 1 AND 20000),
  height      integer NOT NULL CHECK (height BETWEEN 1 AND 20000),
  blurhash    text CHECK (blurhash IS NULL OR length(blurhash) <= 100),
  -- Free text a customer might search for: "red", "marigold", "open lawn".
  tags        text[] NOT NULL DEFAULT '{}',
  -- Drafts are invisible to customers; only an admin route can turn this on.
  is_published boolean NOT NULL DEFAULT false,
  created_by  uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- The public gallery reads published items of one category, newest first; the index covers exactly
-- that so a growing gallery does not turn into a sort of the whole table.
CREATE INDEX inspiration_items_published ON inspiration_items (category_id, created_at DESC) WHERE is_published;
-- Two indexes rather than one expression over all three fields: `array_to_string` is only STABLE,
-- not IMMUTABLE, so Postgres refuses to index an expression containing it. Words go through the
-- text search index, tags through a plain array index, and a search can use either.
CREATE INDEX inspiration_items_search ON inspiration_items
  USING gin (to_tsvector('simple', title || ' ' || COALESCE(description, '')));
CREATE INDEX inspiration_items_tags ON inspiration_items USING gin (tags);

COMMENT ON TABLE inspiration_items IS 'Gallery pictures with their heading and tags. Written by admins; customers only ever read published rows.';
COMMENT ON COLUMN inspiration_items.is_published IS 'Drafts are invisible to customers. Only an admin route can set this.';

-- What a customer kept, with the note they made about it.
CREATE TABLE inspiration_saves (
  customer_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id     uuid NOT NULL REFERENCES inspiration_items(id) ON DELETE CASCADE,
  note        text CHECK (note IS NULL OR length(note) <= 500),
  created_at  timestamptz NOT NULL DEFAULT now(),
  -- Saving twice is the same save, not a second one. The key says so, so no call site has to.
  PRIMARY KEY (customer_id, item_id)
);

CREATE INDEX inspiration_saves_by_customer ON inspiration_saves (customer_id, created_at DESC);

COMMENT ON TABLE inspiration_saves IS 'Pictures a customer kept, with their own note. Owned by the customer; the primary key makes a duplicate save impossible.';

-- A starting set, so the gallery is not an empty screen on the day it ships. Deliberately the
-- headings a wedding is actually planned under, not an abstract taxonomy.
INSERT INTO inspiration_categories (key, name_en, name_hi, sort_order) VALUES
  ('mandap',     'Mandap designs',      'मंडप डिज़ाइन',        1),
  ('stage',      'Stage designs',       'स्टेज डिज़ाइन',        2),
  ('decoration', 'Wedding decoration',  'शादी की सजावट',      3),
  ('floral',     'Floral decoration',   'फूलों की सजावट',      4),
  ('lighting',   'Lighting',            'लाइटिंग',             5),
  ('seating',    'Seating arrangements','बैठने की व्यवस्था',    6),
  ('theme',      'Theme galleries',     'थीम गैलरी',           7);

-- migrate:down
DROP TABLE inspiration_saves;
DROP TABLE inspiration_items;
DROP TABLE inspiration_categories;
