import type { StrapiApp } from '@strapi/strapi/admin';

export default {
  config: { locales: [] },
  bootstrap(app: StrapiApp) {
    const currentToken = window.localStorage.getItem('jwtToken');

    if (currentToken && !currentToken.startsWith('"')) {
      window.localStorage.removeItem('jwtToken');
    }

    const cookieToken = document.cookie
        .split('; ')
        .find((row) => row.startsWith('jwtToken='))
        ?.split('=')[1];

    if (cookieToken) {
      const jsonFormattedToken = JSON.stringify(cookieToken.replace(/"/g, ''));
      window.localStorage.setItem('jwtToken', jsonFormattedToken);
    }
  },
};
