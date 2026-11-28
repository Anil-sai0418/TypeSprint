import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

const getSiteUrl = () => {
  if (import.meta?.env?.VITE_SITE_URL) return import.meta.env.VITE_SITE_URL;
  if (typeof window !== 'undefined') return window.location.origin;
  return 'https://typevex.vercel.app';
};

const DEFAULT_SEO = {
  title: 'TypeVex | Modern Typing Speed Test & WPM Practice',
  description:
    'TypeVex is a fast, modern typing speed test with real-time WPM tracking, accuracy analytics, activity heatmaps, and global leaderboards.',
  image: '/Type-logo.png',
  keywords:
    'TypeVex, TypeVex typing test, typing speed test, WPM calculator, typing practice, touch typing, TypeSprint, typing leaderboard, accuracy test',
  noIndex: false,
};

const ROUTE_SEO = {
  '/': {
    title: 'TypeVex | Modern Typing Speed Test & WPM Practice',
    description:
      'Start your TypeVex typing speed test instantly with real-time WPM tracking, accuracy analytics, and global leaderboards.',
  },
  '/first': {
    title: 'TypeVex | Modern Typing Speed Test & WPM Practice',
    description:
      'Start your TypeVex typing speed test instantly with real-time WPM tracking, accuracy analytics, and global leaderboards.',
  },
  '/home': {
    title: 'Typing Test | TypeVex',
    description:
      'Take the TypeVex typing speed test with live WPM, accuracy feedback, and customizable time or word modes.',
  },
  '/type': {
    title: 'Typing Test | TypeVex',
    description:
      'Take the TypeVex typing speed test with live WPM, accuracy feedback, and customizable time or word modes.',
  },
  '/leaderboard': {
    title: 'Global Leaderboard | TypeVex',
    description:
      'Compare your typing speed, accuracy, and streaks against the fastest typists worldwide on TypeVex.',
  },
  '/login': {
    title: 'Login | TypeVex',
    description: 'Sign in to TypeVex to track your typing progress, streaks, and stats.',
    noIndex: true,
  },
  '/register': {
    title: 'Register | TypeVex',
    description: 'Create a TypeVex account to save your typing history and compete on the leaderboard.',
    noIndex: true,
  },
  '/profile': {
    title: 'Profile | TypeVex',
    description: 'Manage your TypeVex profile, activity heatmap, and typing stats.',
    noIndex: true,
  },
  '/result': {
    title: 'Test Results | TypeVex',
    description: 'Review your recent TypeVex typing test results and performance trends.',
    noIndex: true,
  },
  '/notifications': {
    title: 'Notifications | TypeVex',
    description: 'View your latest TypeVex typing achievements and rank updates.',
    noIndex: true,
  },
};

const SEO = () => {
  const location = useLocation();

  useEffect(() => {
    const siteUrl = getSiteUrl();
    const routeMeta = ROUTE_SEO[location.pathname] || {};
    const meta = { ...DEFAULT_SEO, ...routeMeta };
    const canonical = `${siteUrl}${location.pathname === '/' ? '' : location.pathname}`;
    const robotsContent = meta.noIndex
      ? 'noindex, nofollow'
      : 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';
    const imageUrl = meta.image?.startsWith('http') ? meta.image : `${siteUrl}${meta.image}`;

    const setMeta = (name, content) => {
      if (!content) return;
      let element = document.querySelector(`meta[name="${name}"]`);
      if (!element) {
        element = document.createElement('meta');
        element.setAttribute('name', name);
        document.head.appendChild(element);
      }
      element.setAttribute('content', content);
    };

    const setProperty = (property, content) => {
      if (!content) return;
      let element = document.querySelector(`meta[property="${property}"]`);
      if (!element) {
        element = document.createElement('meta');
        element.setAttribute('property', property);
        document.head.appendChild(element);
      }
      element.setAttribute('content', content);
    };

    const setLink = (rel, href) => {
      let element = document.querySelector(`link[rel="${rel}"]`);
      if (!element) {
        element = document.createElement('link');
        element.setAttribute('rel', rel);
        document.head.appendChild(element);
      }
      element.setAttribute('href', href);
    };

    document.title = meta.title;
    setMeta('description', meta.description);
    setMeta('keywords', meta.keywords);
    setMeta('robots', robotsContent);
    setLink('canonical', canonical);

    setProperty('og:type', 'website');
    setProperty('og:locale', 'en_US');
    setProperty('og:site_name', 'TypeVex');
    setProperty('og:title', meta.title);
    setProperty('og:description', meta.description);
    setProperty('og:url', canonical);
    setProperty('og:image', imageUrl);

    setMeta('twitter:card', 'summary_large_image');
    setMeta('twitter:title', meta.title);
    setMeta('twitter:description', meta.description);
    setMeta('twitter:image', imageUrl);

    // Route-level JSON-LD for WebPage & BreadcrumbList (SEO + GEO)
    const jsonLdId = 'typevex-route-jsonld';
    let scriptEl = document.getElementById(jsonLdId);
    if (!scriptEl) {
      scriptEl = document.createElement('script');
      scriptEl.id = jsonLdId;
      scriptEl.type = 'application/ld+json';
      document.head.appendChild(scriptEl);
    }

    const breadcrumbItems = [
      {
        '@type': 'ListItem',
        position: 1,
        name: 'TypeVex Home',
        item: `${siteUrl}/`,
      },
    ];
    if (location.pathname !== '/' && location.pathname !== '/first') {
      breadcrumbItems.push({
        '@type': 'ListItem',
        position: 2,
        name: meta.title.split('|')[0].trim(),
        item: canonical,
      });
    }

    scriptEl.textContent = JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: meta.title,
      description: meta.description,
      url: canonical,
      isPartOf: {
        '@id': `${siteUrl}/#website`,
      },
      breadcrumb: {
        '@type': 'BreadcrumbList',
        itemListElement: breadcrumbItems,
      },
    });
  }, [location.pathname]);

  return null;
};

export default SEO;
