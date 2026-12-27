# TEST ONLY: this same build saying that it is a later version (updates.e2e.mjs).
FROM grafito-federation-test
RUN sed -i 's/^var version = "[0-9.]*";$/var version = "99.0.0";/' .output/server/_ssr/version-*.mjs \
  && grep -q '^var version = "99.0.0";$' .output/server/_ssr/version-*.mjs
