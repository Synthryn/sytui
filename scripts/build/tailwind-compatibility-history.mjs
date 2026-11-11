// Trusted archive paths, digests and revision history for the Tailwind compatibility contract.
export const CONTRACT_ID = "sytui.tailwind.compatibility";
export const CONTRACT_PATH = "spec/tailwind-compatibility-contract.json";
export const INVENTORY_PATH = "spec/tailwind-compat.json";
export const INVENTORY_SCHEMA_PATH = "spec/tailwind-compat.schema.json";
export const MAPPING_PATH = "spec/tailwind-terminal-mapping.json";
export const HISTORICAL_0_20_MAPPING_ARCHIVE_PATH = "spec/tailwind-terminal-mapping-0.20.json";
export const HISTORICAL_0_20_CONTRACT_ARCHIVE_PATH =
  "spec/tailwind-compatibility-contract-0.20.json";
export const HISTORICAL_0_22_MAPPING_ARCHIVE_PATH = "spec/tailwind-terminal-mapping-0.22.json";
export const HISTORICAL_0_22_CONTRACT_ARCHIVE_PATH =
  "spec/tailwind-compatibility-contract-0.22.json";
export const STYLE_CATALOG_PATH = "spec/sytui/styleir-layout-catalog.json";
export const HISTORICAL_0_5_INVENTORY_PATH = "spec/tailwind-compat-0.5.json";
export const HISTORICAL_0_5_MAPPING_PATH = "spec/tailwind-terminal-mapping-0.5.json";
export const HISTORICAL_0_5_CONTRACT_PATH = "spec/tailwind-compatibility-contract-0.5.json";
export const HISTORICAL_0_6_INVENTORY_PATH = "spec/tailwind-compat-0.6.json";
export const HISTORICAL_0_6_SCHEMA_PATH = "spec/tailwind-compat.schema-0.6.json";
export const HISTORICAL_0_6_MAPPING_PATH = "spec/tailwind-terminal-mapping-0.6.json";
export const HISTORICAL_0_6_CONTRACT_PATH = "spec/tailwind-compatibility-contract-0.6.json";
export const HISTORICAL_0_7_MAPPING_PATH = "spec/tailwind-terminal-mapping-0.7.json";
export const HISTORICAL_0_7_CONTRACT_PATH = "spec/tailwind-compatibility-contract-0.7.json";
export const HISTORICAL_0_8_MAPPING_PATH = "spec/tailwind-terminal-mapping-0.8.json";
export const HISTORICAL_0_8_CONTRACT_PATH = "spec/tailwind-compatibility-contract-0.8.json";
export const HISTORICAL_0_9_MAPPING_PATH = "spec/tailwind-terminal-mapping-0.9.json";
export const HISTORICAL_0_9_CONTRACT_PATH = "spec/tailwind-compatibility-contract-0.9.json";
export const HISTORICAL_0_10_MAPPING_PATH = "spec/tailwind-terminal-mapping-0.10.json";
export const HISTORICAL_0_10_CONTRACT_PATH = "spec/tailwind-compatibility-contract-0.10.json";
export const HISTORICAL_0_11_MAPPING_PATH = "spec/tailwind-terminal-mapping-0.11.json";
export const HISTORICAL_0_11_CONTRACT_PATH = "spec/tailwind-compatibility-contract-0.11.json";
export const HISTORICAL_0_12_MAPPING_PATH = "spec/tailwind-terminal-mapping-0.12.json";
export const HISTORICAL_0_12_CONTRACT_PATH = "spec/tailwind-compatibility-contract-0.12.json";
export const HISTORICAL_0_13_MAPPING_PATH = "spec/tailwind-terminal-mapping-0.13.json";
export const HISTORICAL_0_13_CONTRACT_PATH = "spec/tailwind-compatibility-contract-0.13.json";
export const HISTORICAL_0_14_MAPPING_PATH = "spec/tailwind-terminal-mapping-0.14.json";
export const HISTORICAL_0_14_CONTRACT_PATH = "spec/tailwind-compatibility-contract-0.14.json";
export const HISTORICAL_0_15_MAPPING_PATH = "spec/tailwind-terminal-mapping-0.15.json";
export const HISTORICAL_0_15_CONTRACT_PATH = "spec/tailwind-compatibility-contract-0.15.json";
export const HISTORICAL_0_16_CONTRACT_PATH = "spec/tailwind-compatibility-contract-0.16.json";
export const HISTORICAL_0_17_MAPPING_PATH = "spec/tailwind-terminal-mapping-0.17.json";
export const HISTORICAL_0_17_CONTRACT_PATH = "spec/tailwind-compatibility-contract-0.17.json";
export const HISTORICAL_0_18_MAPPING_PATH = "spec/tailwind-terminal-mapping-0.18.json";
export const HISTORICAL_0_18_CONTRACT_PATH = "spec/tailwind-compatibility-contract-0.18.json";
export const HISTORICAL_0_19_MAPPING_PATH = "spec/tailwind-terminal-mapping-0.19.json";
export const HISTORICAL_0_19_CONTRACT_PATH = "spec/tailwind-compatibility-contract-0.19.json";
export const TRUSTED_0_21_ARCHIVE = Object.freeze({
  contract: Object.freeze({
    path: "spec/tailwind-compatibility-contract-0.21.json",
    sha256: "82174a219c0bcdd6656a6d42d3a17ab5c033dc9c40280bd7f0e91ced2aee3981",
  }),
  mapping: Object.freeze({
    path: "spec/tailwind-terminal-mapping-0.21.json",
    sha256: "af947600f19847e81eea2766e47ea29ee082a46a5f6a69d2561bcf9628f44ed2",
    mappingDigest: "e76d7328c92fde75cb348171dc4168b6e5b4eb6c20ef4a363865f937b0b122f6",
  }),
});

// The ledger is trusted release input. A changed contract needs a new revision,
// not a rehashed 0.1 entry.
export const TRUSTED_REVISION_HISTORY = Object.freeze([
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.1",
    manifest: CONTRACT_PATH,
    manifestDigest: "581b08ff1dc54dcfbfbb4bc1f384cf46785309908f189b547aac820aa7f75c0a",
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.2",
    manifest: CONTRACT_PATH,
    manifestDigest: "86052e5edf7b13abe7469d2638e780416bcb61f7c0af8df4c0af1310f253e203",
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.3",
    manifest: CONTRACT_PATH,
    manifestDigest: "def540fd056991ac9c7cdd4057a6a07567a1f3346098f804e25016ebabb575a8",
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.4",
    manifest: CONTRACT_PATH,
    manifestDigest: "b028b8554dfb25ed604f745b2fe6d1ab5c8361381544e85a984bfdb9079a0e40",
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.5",
    manifest: HISTORICAL_0_5_CONTRACT_PATH,
    manifestDigest: "b57a176308af1390ab9f7604f6b9d98fbc9d1b66db3b74a0156317522d73df1f",
    artifacts: Object.freeze({
      manifestSha256: "3a4cbf754476be58d6186f107558a93cbe3e25dbc709dcf87b8b8e180a448e74",
      inventory: Object.freeze({
        path: HISTORICAL_0_5_INVENTORY_PATH,
        sha256: "ec75aecd72abc74071f253aca174e2a1b33721f76a0ac137d3ff2f91aa3f259b",
      }),
      mapping: Object.freeze({
        path: HISTORICAL_0_5_MAPPING_PATH,
        sha256: "90af124ae1f82d8cf40effe69bc5abb630ca32900224a370510cbf693f7b890e",
        mappingDigest: "d533242ad0acef16fd715f54bc127906d71d73570cff20310b7e800dcc2d8bc2",
      }),
    }),
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.6",
    manifest: HISTORICAL_0_6_CONTRACT_PATH,
    manifestDigest: "fc4976586cc7bf116852e2b7ccaf9ea2f3b4b185869dc0ec73dce54bc251547d",
    artifacts: Object.freeze({
      manifestSha256: "a6809f199be966af663f588a7753108c5d29cc8e1587fca6b1f4699d4d091f13",
      inventory: Object.freeze({
        path: HISTORICAL_0_6_INVENTORY_PATH,
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
        schemaPath: HISTORICAL_0_6_SCHEMA_PATH,
        schemaSha256: "3ee3f57e270a2f902e9c4fcf9c091d24b2bc9b73a19747d05d5984dc6e329c47",
      }),
      mapping: Object.freeze({
        path: HISTORICAL_0_6_MAPPING_PATH,
        sha256: "27e70dd22f64dafb28d8ce05eb445875df736cf61048a6df3be0655c94e042d6",
        mappingDigest: "190872443245bc3ba6ab78b426a75dfc13aa01214dc65119b18e886944b91406",
      }),
    }),
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.7",
    manifest: HISTORICAL_0_7_CONTRACT_PATH,
    manifestDigest: "eb57727d44292e88678fb0fedac7c9915a1896f6274cd504493511544979017a",
    artifacts: Object.freeze({
      manifestSha256: "fee0cfcf9e3c66513bb1d3aca41ec6ce31dba43cc54cf348cfd93b3df26b1a96",
      inventory: Object.freeze({
        path: INVENTORY_PATH,
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
      }),
      mapping: Object.freeze({
        path: HISTORICAL_0_7_MAPPING_PATH,
        sha256: "27e70dd22f64dafb28d8ce05eb445875df736cf61048a6df3be0655c94e042d6",
        mappingDigest: "190872443245bc3ba6ab78b426a75dfc13aa01214dc65119b18e886944b91406",
      }),
    }),
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.8",
    manifest: HISTORICAL_0_8_CONTRACT_PATH,
    manifestDigest: "8a9145bcb0e97886aa9932466d9a6df3bcd7adf7025b4be11deb59bd9837f722",
    artifacts: Object.freeze({
      manifestSha256: "a3d7fa78300183bea7bf7b1d2b78bff7a4238fc25afdce5765adc41a08d0c7dd",
      inventory: Object.freeze({
        path: INVENTORY_PATH,
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
      }),
      mapping: Object.freeze({
        path: HISTORICAL_0_8_MAPPING_PATH,
        sha256: "e797aa5a4da443b36e384f03a6c79e3ebd79c83a1ff34e066366836f33e66a0c",
        mappingDigest: "743a174c7dfe02c7661852b94b8f0800f7be78b78d1d19a12d56f7ec332a8644",
      }),
    }),
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.9",
    manifest: HISTORICAL_0_9_CONTRACT_PATH,
    manifestDigest: "0c1c884096c0557d15526ffdf98d016c3c7ef8973f172d5e8f34405a32f1d0fa",
    artifacts: Object.freeze({
      manifestSha256: "ec6fa420c1819ebb5a27acb762f7628fb367ceec7d89a46d1f86beb64d6e8780",
      inventory: Object.freeze({
        path: INVENTORY_PATH,
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
      }),
      mapping: Object.freeze({
        path: HISTORICAL_0_9_MAPPING_PATH,
        sha256: "33dcca66a9f056479491cbff30af655298fd12cf833c41d5f817420716f5e2b5",
        mappingDigest: "fbbd04a8f80f82b483b38b6b46347c11b4ebac8b8de02b8508ff3df061b7548b",
      }),
    }),
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.10",
    manifest: HISTORICAL_0_10_CONTRACT_PATH,
    manifestDigest: "9dcab30a4370756342719de8aa6b5bb21895fff91537fe6109894a5d73c91e3b",
    artifacts: Object.freeze({
      manifestSha256: "23b8a5ce6604d8eb5ac317aa7ddab2e2088ae4f274a0a8f2d5387248ded9e394",
      inventory: Object.freeze({
        path: INVENTORY_PATH,
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
      }),
      mapping: Object.freeze({
        path: HISTORICAL_0_10_MAPPING_PATH,
        sha256: "e5452884233262ad70c0955e3abefd5eabc19074924f6bb5a383a7714b57dd7c",
        mappingDigest: "3f1b455f32f2d7959ba01c9ffa820d4db07833efdc3c89e2011560599c834211",
      }),
    }),
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.11",
    manifest: HISTORICAL_0_11_CONTRACT_PATH,
    manifestDigest: "25d0592aa6b75c7f7207828b579bb30dc7269d97e90f84b2528320e314316872",
    artifacts: Object.freeze({
      manifestSha256: "e0b9c634f031e6f20eb5c9fa00e4e88a485d5eb47af26474eb17707676d6d4e7",
      inventory: Object.freeze({
        path: INVENTORY_PATH,
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
      }),
      mapping: Object.freeze({
        path: HISTORICAL_0_11_MAPPING_PATH,
        sha256: "3e6600c21451ac97a7ae30a28d1e4780c6cf195f6e757416a643fd18d13462fa",
        mappingDigest: "a3ff3e96c3f382f380a8ee97302a4cc0ffe769785e2a2d35415577b5281c935b",
      }),
    }),
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.12",
    manifest: HISTORICAL_0_12_CONTRACT_PATH,
    manifestDigest: "4aae52e6ee2c55a2a830a6315a722f272ff6f212af3d5cd80f7cc87a18bfd1a3",
    artifacts: Object.freeze({
      manifestSha256: "f3877ee20bf6d45cc5d5407eb91c342d9405355da581b07b53c969b571d7c73a",
      inventory: Object.freeze({
        path: INVENTORY_PATH,
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
      }),
      mapping: Object.freeze({
        path: HISTORICAL_0_12_MAPPING_PATH,
        sha256: "687f5ad905f9643f1f663cb0d15e8f8e0b9753852c79af6a120c81b48c5cecbb",
        mappingDigest: "80f35d998ee1843c04714bc659ca3c45dcc2d5719e85ba5032c21cb5156b3869",
      }),
    }),
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.13",
    manifest: HISTORICAL_0_13_CONTRACT_PATH,
    manifestDigest: "522fda2887c64ebdd809df2948356efdc5f03d873dd784a231d303ec816f1ab1",
    artifacts: Object.freeze({
      manifestSha256: "31ab765a71a11d7284aabb8ff4b1907b4f27f74b74b3f17c7f8fcdb45a474bd7",
      inventory: Object.freeze({
        path: INVENTORY_PATH,
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
      }),
      mapping: Object.freeze({
        path: HISTORICAL_0_13_MAPPING_PATH,
        sha256: "814a369ced2f83df164bbf05be19de3f0f8accacebb842dee40f9da70b59c8c5",
        mappingDigest: "215ba81f5e9cae6cfa52c16e368dbcaafe34665ed0f3864bdef0e399a7b6986f",
      }),
    }),
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.14",
    manifest: HISTORICAL_0_14_CONTRACT_PATH,
    manifestDigest: "0887ce5d06bfc667205cf0b7e92ad86b4008e26d7eefe4072f17f38241d9c724",
    artifacts: Object.freeze({
      manifestSha256: "53141c229f3357b5e594150e22f4fbc8383a8af36a259c6bc0676ff6f14fb145",
      inventory: Object.freeze({
        path: INVENTORY_PATH,
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
      }),
      mapping: Object.freeze({
        path: HISTORICAL_0_14_MAPPING_PATH,
        sha256: "86927f67d6c64a3c973cd74add58e69ba350e3995eda07608c57e13d3c086783",
        mappingDigest: "72240d6db582e7f456a12b4e1fd594fdb94ad2b5c180e6d4fdaf93630f9a0ac2",
      }),
    }),
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.15",
    manifest: HISTORICAL_0_15_CONTRACT_PATH,
    manifestDigest: "e72a00d29a9fece0722a2e081029fc8255ac8637ba59393fd3ae6cc3f9f1df59",
    artifacts: Object.freeze({
      manifestSha256: "a74fd8b94482acd109d339ad350dfe7f2ee0b6401dd7708316979851982c910c",
      inventory: Object.freeze({
        path: INVENTORY_PATH,
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
      }),
      mapping: Object.freeze({
        path: HISTORICAL_0_15_MAPPING_PATH,
        sha256: "eea44a34c8fa35fa1bb4635b85fab46d70abaf7183f57965bd2811744347a1f9",
        mappingDigest: "09cf831c515d9bc06fbc5502adc4bb891d867b14fabe599bb327412180ea1cef",
      }),
    }),
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.16",
    manifest: HISTORICAL_0_16_CONTRACT_PATH,
    manifestDigest: "dc1999f18e3fc1deef45b2a8550664f5f2e75526c7c560b18bceda61e9592683",
    artifacts: Object.freeze({
      manifestSha256: "f078ba56817362fb863f2c4032832a344c8967de4976aec842f56d249c798727",
      inventory: Object.freeze({
        path: INVENTORY_PATH,
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
      }),
      mapping: Object.freeze({
        path: HISTORICAL_0_15_MAPPING_PATH,
        sha256: "eea44a34c8fa35fa1bb4635b85fab46d70abaf7183f57965bd2811744347a1f9",
        mappingDigest: "09cf831c515d9bc06fbc5502adc4bb891d867b14fabe599bb327412180ea1cef",
      }),
    }),
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.17",
    manifest: HISTORICAL_0_17_CONTRACT_PATH,
    manifestDigest: "0acbe3dc3465c5e33458b42499ccac706979131cd2f4ca118351f6e70bbdf2ab",
    artifacts: Object.freeze({
      manifestSha256: "20a57262880904f8e3b72d7ef423ed314352dd6e13fc179a08859b799edc4e5f",
      inventory: Object.freeze({
        path: INVENTORY_PATH,
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
      }),
      mapping: Object.freeze({
        path: HISTORICAL_0_17_MAPPING_PATH,
        sha256: "7211fa06be6a56f71fceaa2fbb0bc4185417a98cdad7dab2eba58f5de9884e41",
        mappingDigest: "7d163bbef76cd021b1f149b560368c6ec593e0ab1b3bc2aa5d8cebb94cb00468",
      }),
    }),
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.18",
    manifest: HISTORICAL_0_18_CONTRACT_PATH,
    manifestDigest: "ab6de811d74f4a5509f9f8429d5581275f3a05608f5b8c07cab5110d39b05e1b",
    artifacts: Object.freeze({
      manifestSha256: "07837e5265cb339e8b887544c4c9c8ec826d4567403bd52d48b60dc79ebaccb0",
      inventory: Object.freeze({
        path: INVENTORY_PATH,
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
      }),
      mapping: Object.freeze({
        path: HISTORICAL_0_18_MAPPING_PATH,
        sha256: "dd6de098cac925ec6da2c0b452cb8be4b6fa1580f1b029f4b097a0115d5e1a79",
        mappingDigest: "bff4dd8702a59590cc14a027161aa042b9e6eea8619f6d9b55f3b78c3dad7559",
      }),
    }),
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.19",
    manifest: HISTORICAL_0_19_CONTRACT_PATH,
    manifestDigest: "c10ff86fa28d642a906abb5e4104b5179725b0316cf80aa45ac21a953a26b0d9",
    artifacts: Object.freeze({
      manifestSha256: "51391cb8c6d448d188eae0d83bea2c2cb6952a6974d129d1f2a8224c6811cc60",
      inventory: Object.freeze({
        path: INVENTORY_PATH,
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
      }),
      mapping: Object.freeze({
        path: HISTORICAL_0_19_MAPPING_PATH,
        sha256: "4327785f58b8a52ef6cef7cdc426330a652240e6d3312fb9bae88471048bd59b",
        mappingDigest: "42a8f16604e79f649e89f2265d509c8c5d68636ebce0cc06a713a7efdd4d2923",
      }),
    }),
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.20",
    manifest: CONTRACT_PATH,
    manifestDigest: "b7ce6cb2ba5fc1d14744515c084a2dc796b968edf18c737dc19c58849c94e767",
    artifacts: Object.freeze({
      manifestSha256: "cca7d413b56d9436271ec7cb60c326a0a87528b006083475b2b01c0bc5183e19",
      inventory: Object.freeze({
        path: INVENTORY_PATH,
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
      }),
      mapping: Object.freeze({
        path: MAPPING_PATH,
        sha256: "36c105f09b6c7abc68254418d42f0c34fa879cf73b81fb700e8cc867c4fd80ed",
        mappingDigest: "9846f19acdc96b7c3812e0e77dca6a688a958d5d44ccb3e380531fa892d93e30",
      }),
    }),
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.21",
    manifest: CONTRACT_PATH,
    manifestDigest: "2fb2a62bdb97f04ca9baf05dc780f6d0422dc8be14e29f3b0a4190c58028359d",
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.22",
    manifest: CONTRACT_PATH,
    manifestDigest: "7e5598db0394d476a4c417d925226cc3076df8edc13c6b21f62a4016613aa0a2",
    artifacts: Object.freeze({
      manifestSha256: "ba10c5e58d6304ee6c6c7db8471f77c2b1c32c2d597e4a3ee80ee9e6ca9341cb",
      inventory: Object.freeze({
        path: INVENTORY_PATH,
        schemaPath: INVENTORY_SCHEMA_PATH,
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
        schemaSha256: "05c06568d6c6ef3f844fc0e2009bf7a8ff6c5de37cb166ee9e8bb43cf078bdba",
      }),
      mapping: Object.freeze({
        path: MAPPING_PATH,
        sha256: "f2f5ee5de5cce9ee93530fc730bca0748fe663f0e8f3ae8567951a0ae593c3e7",
        mappingDigest: "deb673210058cd81be5412b7cefc4ad3b461316bb79dfde182d23fcaaf44e7e0",
      }),
    }),
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.23",
    manifest: CONTRACT_PATH,
    manifestDigest: "19f0009ee0f4044ae4eb056b0b87fba26bd901c078eb8479a80c5556f425b091",
    artifacts: Object.freeze({
      manifestSha256: "acd3397608658821fa395179f5fec16c59f2b8a2c8579fcabb822b26ec94b2bf",
      inventory: Object.freeze({
        path: INVENTORY_PATH,
        schemaPath: INVENTORY_SCHEMA_PATH,
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
        schemaSha256: "05c06568d6c6ef3f844fc0e2009bf7a8ff6c5de37cb166ee9e8bb43cf078bdba",
      }),
      mapping: Object.freeze({
        path: MAPPING_PATH,
        sha256: "1475c64c24362a9a6cdca6976e22d10bc1650bcfeddad83a646add673124f6e8",
        mappingDigest: "943344dfb0c1caa2b11fba62207bb64b7b50d57f1952f34c9d0f3ff0f42bf9b6",
      }),
    }),
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.24",
    manifest: CONTRACT_PATH,
    manifestDigest: "fbceb0e959fbf1e63150f2e349aee31fe2ff1f6215155ab1f5fc10336dbc34e1",
    artifacts: Object.freeze({
      manifestSha256: "e7c63a3e3e5a4f6c470647888a72a0464c9827b8aba6bbfd077b821811247cba",
      inventory: Object.freeze({
        path: INVENTORY_PATH,
        schemaPath: INVENTORY_SCHEMA_PATH,
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
        schemaSha256: "05c06568d6c6ef3f844fc0e2009bf7a8ff6c5de37cb166ee9e8bb43cf078bdba",
      }),
      mapping: Object.freeze({
        path: MAPPING_PATH,
        sha256: "1475c64c24362a9a6cdca6976e22d10bc1650bcfeddad83a646add673124f6e8",
        mappingDigest: "943344dfb0c1caa2b11fba62207bb64b7b50d57f1952f34c9d0f3ff0f42bf9b6",
      }),
    }),
  }),
  Object.freeze({
    contractId: CONTRACT_ID,
    revision: "0.25",
    manifest: CONTRACT_PATH,
    manifestDigest: "8ba772eb4f818c9db7ec3932ccf81e9031e41a790ac694770fd92e1754e5696a",
    artifacts: Object.freeze({
      manifestSha256: "f06bece257e3b6b9cc698e30833e38830a56416a73a72e584c99109ea32511d0",
      inventory: Object.freeze({
        path: INVENTORY_PATH,
        schemaPath: INVENTORY_SCHEMA_PATH,
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
        schemaSha256: "05c06568d6c6ef3f844fc0e2009bf7a8ff6c5de37cb166ee9e8bb43cf078bdba",
      }),
      mapping: Object.freeze({
        path: MAPPING_PATH,
        sha256: "d129f671892edd25cc8062ba060656671a37cc56c213450f021c3fd2734a8188",
        mappingDigest: "a23fe39fd3e300a5b550f3cdd9c57e8e5701f849286484c04dab80be4a030156",
      }),
    }),
  }),
  Object.freeze({
    contractId: "sytui.tailwind.compatibility",
    revision: "0.26",
    manifest: "spec/tailwind-compatibility-contract.json",
    manifestDigest: "bb54da1c96bc8ebfd5e2ab5da46a15a89f56366bf5577542005fcb1500f95c39",
    artifacts: Object.freeze({
      manifestSha256: "fd54ecd77f23e7c7527718301d3aefaf522ba3f3567b3412ed4df9742979c0bc",
      inventory: Object.freeze({
        path: "spec/tailwind-compat.json",
        schemaPath: "spec/tailwind-compat.schema.json",
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
        schemaSha256: "05c06568d6c6ef3f844fc0e2009bf7a8ff6c5de37cb166ee9e8bb43cf078bdba",
      }),
      mapping: Object.freeze({
        path: "spec/tailwind-terminal-mapping.json",
        sha256: "1bb44ce785ea54728308014494ba0c431e848f8fd66fd10b06136a6b544dad0b",
        mappingDigest: "ac785b34325452e859a71c3a05ec3180db4188403e151a8f9b7abbdbe844718b",
      }),
    }),
  }),
  Object.freeze({
    contractId: "sytui.tailwind.compatibility",
    revision: "0.27",
    manifest: "spec/tailwind-compatibility-contract.json",
    manifestDigest: "e656e146ed7c64d5c167b0b892af36930ed70a30714cd4afc7478577947d10ec",
    artifacts: Object.freeze({
      manifestSha256: "eee69055713493d6536d36616d4eb37e82af1e7823f5371dac9d6b84876aef4c",
      inventory: Object.freeze({
        path: "spec/tailwind-compat.json",
        schemaPath: "spec/tailwind-compat.schema.json",
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
        schemaSha256: "05c06568d6c6ef3f844fc0e2009bf7a8ff6c5de37cb166ee9e8bb43cf078bdba",
      }),
      mapping: Object.freeze({
        path: "spec/tailwind-terminal-mapping.json",
        sha256: "01a2053c703a1b007bb73ad8429959fff2cf5ada589a362634a3d73f4a20b7d3",
        mappingDigest: "bf9f21d6b446c4e7b74f18240186a24d239ebe0b93d113241c781a6ecbbe35d0",
      }),
    }),
  }),
  Object.freeze({
    contractId: "sytui.tailwind.compatibility",
    revision: "0.28",
    manifest: "spec/tailwind-compatibility-contract.json",
    manifestDigest: "116c85bbbbd218d5a604a891c3f731cb4165c31b0204dd4a57a61783fcd3d139",
    artifacts: Object.freeze({
      manifestSha256: "c28570955aa2a6fb00e5c809a08f6f562f054241e668e344cdb4e0104fb67f23",
      inventory: Object.freeze({
        path: "spec/tailwind-compat.json",
        schemaPath: "spec/tailwind-compat.schema.json",
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
        schemaSha256: "05c06568d6c6ef3f844fc0e2009bf7a8ff6c5de37cb166ee9e8bb43cf078bdba",
      }),
      mapping: Object.freeze({
        path: "spec/tailwind-terminal-mapping.json",
        sha256: "840c25bcd40461eda10bc7489903270afa09d38e07000a66a96331462a4d695e",
        mappingDigest: "b0ece46bdd17e5ac874e60c4e39c98c3998bccc807edbff4c9d358a1d43c6ec8",
      }),
    }),
  }),
  Object.freeze({
    contractId: "sytui.tailwind.compatibility",
    revision: "0.29",
    manifest: "spec/tailwind-compatibility-contract.json",
    manifestDigest: "404af322cc58d5c0bf7de443ba976f374d7103690c5b7befa05760ea3de35f74",
    artifacts: Object.freeze({
      manifestSha256: "a7865b86e93b7a955abc878fd39e5e23f5b7c15e900d3d6027218222d45155a5",
      inventory: Object.freeze({
        path: "spec/tailwind-compat.json",
        schemaPath: "spec/tailwind-compat.schema.json",
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
        schemaSha256: "05c06568d6c6ef3f844fc0e2009bf7a8ff6c5de37cb166ee9e8bb43cf078bdba",
      }),
      mapping: Object.freeze({
        path: "spec/tailwind-terminal-mapping.json",
        sha256: "102af81de885a0e4297736ce9d491652a96e1d2ba0b939a9632e1aba4473ca07",
        mappingDigest: "ee414c120aa392924e0011aed9ecfdc213cfc5019144328119ff5805eba87b92",
      }),
    }),
  }),
  Object.freeze({
    contractId: "sytui.tailwind.compatibility",
    revision: "0.30",
    manifest: "spec/tailwind-compatibility-contract.json",
    manifestDigest: "843321245c3d4ce5164102d894c2d2df031a28c2ad69cef96b4fc61b7aeae4c0",
    artifacts: Object.freeze({
      manifestSha256: "9fc589c1721d66e9fc29ec3c2fcb6106973cb9579e6c3000b70a6485bdb361be",
      inventory: Object.freeze({
        path: "spec/tailwind-compat.json",
        schemaPath: "spec/tailwind-compat.schema.json",
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
        schemaSha256: "05c06568d6c6ef3f844fc0e2009bf7a8ff6c5de37cb166ee9e8bb43cf078bdba",
      }),
      mapping: Object.freeze({
        path: "spec/tailwind-terminal-mapping.json",
        sha256: "8e9bf684b21a0abfad2fdb52287b7c78b1dfb659967ea00ea745ebe1f261fcda",
        mappingDigest: "481cb30b0ef82fa6e32226c2047fb94ae61234fee99bd9e41ea4549fe6498530",
      }),
    }),
  }),
  Object.freeze({
    contractId: "sytui.tailwind.compatibility",
    revision: "0.31",
    manifest: "spec/tailwind-compatibility-contract.json",
    manifestDigest: "8735fb01ac11be4251a1d973eea34409969f12038a6cdd342894aa0ad684f3cc",
    artifacts: Object.freeze({
      manifestSha256: "c61db59379ecfd430964a94c87534e45e7b93dffad8b1b58a03fb24fd4b121cb",
      inventory: Object.freeze({
        path: "spec/tailwind-compat.json",
        schemaPath: "spec/tailwind-compat.schema.json",
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
        schemaSha256: "05c06568d6c6ef3f844fc0e2009bf7a8ff6c5de37cb166ee9e8bb43cf078bdba",
      }),
      mapping: Object.freeze({
        path: "spec/tailwind-terminal-mapping.json",
        sha256: "d4e7e47b2105ae50e606ec64a9352e52b6080721c64b176987351cdc13cc1149",
        mappingDigest: "c8659fc0839d59e8a684ed54c30fa8e59d7b90010a897549525de027449d1c42",
      }),
    }),
  }),
  Object.freeze({
    contractId: "sytui.tailwind.compatibility",
    revision: "0.32",
    manifest: "spec/tailwind-compatibility-contract.json",
    manifestDigest: "1eaac5e00726cff143710772adc815b9991a5b84e019c8b4b973fde44a2f67e4",
    artifacts: Object.freeze({
      manifestSha256: "1f548422d4ba7bf03fe217fcde9a378229781b3652333f590dbf7f7b6a00eec0",
      inventory: Object.freeze({
        path: "spec/tailwind-compat.json",
        schemaPath: "spec/tailwind-compat.schema.json",
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
        schemaSha256: "05c06568d6c6ef3f844fc0e2009bf7a8ff6c5de37cb166ee9e8bb43cf078bdba",
      }),
      mapping: Object.freeze({
        path: "spec/tailwind-terminal-mapping.json",
        sha256: "319616950f03a6df75fe4d1858f7c42e0aeee1719f7aeb3cd57009991ca9fcef",
        mappingDigest: "c87c8b9603e50590b57e622f23d0a3f2fec6c98426d3938fe630eefc7e84af4b",
      }),
    }),
  }),
  Object.freeze({
    contractId: "sytui.tailwind.compatibility",
    revision: "0.33",
    manifest: "spec/tailwind-compatibility-contract.json",
    manifestDigest: "165a7afa2d0eb6fa5f57a0d6cfae08fc8f4871883831bb0cc21618279b78fea6",
    artifacts: Object.freeze({
      manifestSha256: "bc245d1dac455576d32fbfdd6850a51aaf11834ccdb9fc73ba65b7829a9941fc",
      inventory: Object.freeze({
        path: "spec/tailwind-compat.json",
        schemaPath: "spec/tailwind-compat.schema.json",
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
        schemaSha256: "05c06568d6c6ef3f844fc0e2009bf7a8ff6c5de37cb166ee9e8bb43cf078bdba",
      }),
      mapping: Object.freeze({
        path: "spec/tailwind-terminal-mapping.json",
        sha256: "319616950f03a6df75fe4d1858f7c42e0aeee1719f7aeb3cd57009991ca9fcef",
        mappingDigest: "c87c8b9603e50590b57e622f23d0a3f2fec6c98426d3938fe630eefc7e84af4b",
      }),
    }),
  }),
  Object.freeze({
    contractId: "sytui.tailwind.compatibility",
    revision: "0.34",
    manifest: "spec/tailwind-compatibility-contract.json",
    manifestDigest: "5bd229a208e05a87aaee6e32f5332863965ed9d9de44934bf92692c9e70dccd2",
    artifacts: Object.freeze({
      manifestSha256: "1144a1496a48571b9dc10837daea22c0e28f4749152a5fb85d0498b13d41e7af",
      inventory: Object.freeze({
        path: "spec/tailwind-compat.json",
        schemaPath: "spec/tailwind-compat.schema.json",
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
        schemaSha256: "05c06568d6c6ef3f844fc0e2009bf7a8ff6c5de37cb166ee9e8bb43cf078bdba",
      }),
      mapping: Object.freeze({
        path: "spec/tailwind-terminal-mapping.json",
        sha256: "444012f0d5c75043cac8337f9a8d106ec10077df8696e5b2b93098aa72affaeb",
        mappingDigest: "afef6038f412b9181f9000b8b2d29057d5256c32a20fe6fd9d0816a345831a8b",
      }),
    }),
  }),
  Object.freeze({
    contractId: "sytui.tailwind.compatibility",
    revision: "0.35",
    manifest: "spec/tailwind-compatibility-contract.json",
    manifestDigest: "913e7679cd2b325d646a45542377f36e596ebc517ccbc0f2a66932c6730fc220",
    artifacts: Object.freeze({
      manifestSha256: "1542121e717f3b65094bb15293e64b6317678f88c36f1619018d3ddd4fb47489",
      inventory: Object.freeze({
        path: "spec/tailwind-compat.json",
        schemaPath: "spec/tailwind-compat.schema.json",
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
        schemaSha256: "05c06568d6c6ef3f844fc0e2009bf7a8ff6c5de37cb166ee9e8bb43cf078bdba",
      }),
      mapping: Object.freeze({
        path: "spec/tailwind-terminal-mapping.json",
        sha256: "77572b4a1d58f17f83f46548a7b2a9d93005c39c036a718bd58a98ddbeab12f6",
        mappingDigest: "125c916ba7afa51216299e61df4c5d4cfa7e9e7facffd590fce3fa287920c9bc",
      }),
    }),
  }),
  Object.freeze({
    contractId: "sytui.tailwind.compatibility",
    revision: "0.36",
    manifest: "spec/tailwind-compatibility-contract.json",
    manifestDigest: "2bb00d20101a736d4021e89f3af3278a702097f25a87ce0dbd34dbead83a2102",
    artifacts: Object.freeze({
      manifestSha256: "bec2bc9f3e67eb56916914681ef9c298cf4258d8d2f2f15c399897cffdf63182",
      inventory: Object.freeze({
        path: "spec/tailwind-compat.json",
        schemaPath: "spec/tailwind-compat.schema.json",
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
        schemaSha256: "05c06568d6c6ef3f844fc0e2009bf7a8ff6c5de37cb166ee9e8bb43cf078bdba",
      }),
      mapping: Object.freeze({
        path: "spec/tailwind-terminal-mapping.json",
        sha256: "a5179574a2f1dfd9b6eee8f08b966a3049f8ffacb18f95684d9fd7afe19ffafb",
        mappingDigest: "1ac4d78b7993fb158228541340948533d447742faf0aa2782c6b19795efbdb83",
      }),
    }),
  }),
  Object.freeze({
    contractId: "sytui.tailwind.compatibility",
    revision: "0.37",
    manifest: "spec/tailwind-compatibility-contract.json",
    manifestDigest: "3dba512900b707ee387cd7d22365c595e3cd568250062aaaf1c49e05c7c1f924",
    artifacts: Object.freeze({
      manifestSha256: "f30fafc7161d8b17de455e49e5275623a9762dc15007ebd68b2843346f9149f8",
      inventory: Object.freeze({
        path: "spec/tailwind-compat.json",
        schemaPath: "spec/tailwind-compat.schema.json",
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
        schemaSha256: "05c06568d6c6ef3f844fc0e2009bf7a8ff6c5de37cb166ee9e8bb43cf078bdba",
      }),
      mapping: Object.freeze({
        path: "spec/tailwind-terminal-mapping.json",
        sha256: "a5179574a2f1dfd9b6eee8f08b966a3049f8ffacb18f95684d9fd7afe19ffafb",
        mappingDigest: "1ac4d78b7993fb158228541340948533d447742faf0aa2782c6b19795efbdb83",
      }),
    }),
  }),
  Object.freeze({
    contractId: "sytui.tailwind.compatibility",
    revision: "0.38",
    manifest: "spec/tailwind-compatibility-contract.json",
    manifestDigest: "04c18cbdb2327dcd2d349228a41d0cf538440f452fa7b9ab76ac7ee3d56bbdd7",
    artifacts: Object.freeze({
      manifestSha256: "d53b3fbd1b480a61eb5ff1e891ff9d5f02c1eb54f866218784fac9c5cce2d1b1",
      inventory: Object.freeze({
        path: "spec/tailwind-compat.json",
        schemaPath: "spec/tailwind-compat.schema.json",
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
        schemaSha256: "05c06568d6c6ef3f844fc0e2009bf7a8ff6c5de37cb166ee9e8bb43cf078bdba",
      }),
      mapping: Object.freeze({
        path: "spec/tailwind-terminal-mapping.json",
        sha256: "a5179574a2f1dfd9b6eee8f08b966a3049f8ffacb18f95684d9fd7afe19ffafb",
        mappingDigest: "1ac4d78b7993fb158228541340948533d447742faf0aa2782c6b19795efbdb83",
      }),
    }),
  }),
  Object.freeze({
    contractId: "sytui.tailwind.compatibility",
    revision: "0.39",
    manifest: "spec/tailwind-compatibility-contract.json",
    manifestDigest: "0966f41a2ebbb4dfe096de61b3f77eb30b1340624517b17942333cd6182d758e",
    artifacts: Object.freeze({
      manifestSha256: "fbfe95951f612c2e81cda34b10ba8ecf456963c06321f68b54baa36cd23bb7d7",
      inventory: Object.freeze({
        path: "spec/tailwind-compat.json",
        schemaPath: "spec/tailwind-compat.schema.json",
        sha256: "111864d478d8e0dea98435fb50299e8fb23b1b7f22174d8257ff3a9ba6e9052f",
        schemaSha256: "05c06568d6c6ef3f844fc0e2009bf7a8ff6c5de37cb166ee9e8bb43cf078bdba",
      }),
      mapping: Object.freeze({
        path: "spec/tailwind-terminal-mapping.json",
        sha256: "a5179574a2f1dfd9b6eee8f08b966a3049f8ffacb18f95684d9fd7afe19ffafb",
        mappingDigest: "1ac4d78b7993fb158228541340948533d447742faf0aa2782c6b19795efbdb83",
      }),
    }),
  }),
]);
