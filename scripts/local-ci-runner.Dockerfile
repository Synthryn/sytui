# Local runner image for `npm run ci:local`.
FROM --platform=linux/arm64 quay.io/pypa/manylinux_2_28_aarch64@sha256:ad74e53b713f3b07d8c889c526dc0c6500da9827b45e38739570875fef52e28f AS sytui-gnu-producer

FROM --platform=linux/arm64 ghcr.io/catthehacker/ubuntu:act-24.04@sha256:f05db75c09fd27e3a7c36a48e3b91c6fe2633d386d37bfb099d1aedd23c9c86d

RUN mkdir -p /opt/hostedtoolcache/node/22.23.2 \
    && chown ubuntu:1000 /opt/hostedtoolcache/node/22.23.2

# Keep this closure in lockstep with the aarch64 GNU producer in the native
# provenance schema. Symlinks are recreated explicitly because Docker COPY
# follows source symlinks, while the authenticated closure hashes their links.
COPY --from=sytui-gnu-producer /usr/bin/aarch64-redhat-linux-gcc /usr/bin/gcc /usr/bin/ld.bfd /usr/bin/nm /usr/bin/objcopy /usr/bin/readelf /opt/sytui-gnu-toolchain/usr/bin/
COPY --from=sytui-gnu-producer /usr/lib/gcc/aarch64-redhat-linux/8/crtbegin.o /usr/lib/gcc/aarch64-redhat-linux/8/crtbeginS.o /usr/lib/gcc/aarch64-redhat-linux/8/crtbeginT.o /usr/lib/gcc/aarch64-redhat-linux/8/crtend.o /usr/lib/gcc/aarch64-redhat-linux/8/crtendS.o /usr/lib/gcc/aarch64-redhat-linux/8/libgcc.a /usr/lib/gcc/aarch64-redhat-linux/8/libgcc_eh.a /usr/lib/gcc/aarch64-redhat-linux/8/libgcc_s.so /opt/sytui-gnu-toolchain/usr/lib/gcc/aarch64-redhat-linux/8/
COPY --from=sytui-gnu-producer /usr/libexec/gcc/aarch64-redhat-linux/8/collect2 /opt/sytui-gnu-toolchain/usr/libexec/gcc/aarch64-redhat-linux/8/collect2
COPY --from=sytui-gnu-producer /usr/lib64/Scrt1.o /usr/lib64/crt1.o /usr/lib64/crti.o /usr/lib64/crtn.o /usr/lib64/libc.so /usr/lib64/libc_nonshared.a /usr/lib64/libc-2.28.so /usr/lib64/libm-2.28.so /usr/lib64/libdl-2.28.so /usr/lib64/libpthread-2.28.so /usr/lib64/librt-2.28.so /usr/lib64/libutil-2.28.so /usr/lib64/libgcc_s-8-20210514.so.1 /usr/lib64/ld-2.28.so /usr/lib64/libbfd-2.30-128.el8_10.so /opt/sytui-gnu-toolchain/usr/lib64/

RUN ln -s usr/lib /opt/sytui-gnu-toolchain/lib \
    && ln -s usr/lib64 /opt/sytui-gnu-toolchain/lib64 \
    && ln -s ../lib64/ld-2.28.so /opt/sytui-gnu-toolchain/usr/lib/ld-linux-aarch64.so.1 \
    && ln -s libc-2.28.so /opt/sytui-gnu-toolchain/usr/lib64/libc.so.6 \
    && ln -s libm.so.6 /opt/sytui-gnu-toolchain/usr/lib64/libm.so \
    && ln -s libm-2.28.so /opt/sytui-gnu-toolchain/usr/lib64/libm.so.6 \
    && ln -s libdl.so.2 /opt/sytui-gnu-toolchain/usr/lib64/libdl.so \
    && ln -s libdl-2.28.so /opt/sytui-gnu-toolchain/usr/lib64/libdl.so.2 \
    && ln -s libpthread.so.0 /opt/sytui-gnu-toolchain/usr/lib64/libpthread.so \
    && ln -s libpthread-2.28.so /opt/sytui-gnu-toolchain/usr/lib64/libpthread.so.0 \
    && ln -s librt.so.1 /opt/sytui-gnu-toolchain/usr/lib64/librt.so \
    && ln -s librt-2.28.so /opt/sytui-gnu-toolchain/usr/lib64/librt.so.1 \
    && ln -s libutil.so.1 /opt/sytui-gnu-toolchain/usr/lib64/libutil.so \
    && ln -s libutil-2.28.so /opt/sytui-gnu-toolchain/usr/lib64/libutil.so.1 \
    && ln -s libgcc_s-8-20210514.so.1 /opt/sytui-gnu-toolchain/usr/lib64/libgcc_s.so.1 \
    && ln -s ld-2.28.so /opt/sytui-gnu-toolchain/usr/lib64/ld-linux-aarch64.so.1

ENV SYTUI_GNU_TOOLCHAIN_ROOT=/opt/sytui-gnu-toolchain \
    SYTUI_GNU_MACHINE=aarch64-redhat-linux
