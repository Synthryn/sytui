# Local runner image for `npm run ci:local`.
FROM ghcr.io/catthehacker/ubuntu:act-latest@sha256:c6b8a5de2325d50a67c5bdf15160948317bde0641b96fe1f4e256f0e700cbfbf

RUN mkdir -p /opt/hostedtoolcache/node/22.23.2 \
    && chown ubuntu:1000 /opt/hostedtoolcache/node/22.23.2
