export default [
  'strapi::logger',
  'strapi::errors',
  'strapi::security',
  'strapi::cors',
  'strapi::poweredBy',
  'strapi::query',
  'strapi::body',
  {
    name: 'strapi::session',
    config: {
      maxAge: 7 * 24 * 60 * 60 * 1000,
    },
  },
  'strapi::favicon',
  'strapi::public',
];
