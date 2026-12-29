//! Reading only the evidence that changed must leave exactly what reading all of it leaves.

use sytui_protocol::{HostHandle, Mutation, NodeGeneration, NodeId, SessionId};

use super::Engine;
use crate::style_programs_tests::{register, run};
use crate::{ProgramEnvironment, StyleCacheNodeIdentity, StyleLocalVariantContext};

/// `hover:bg-red-500`, `group-hover:flex`, `hover:focus:flex`, `has-[:checked]:bg-blue-50`,
/// `in-focus:opacity-100`, `@container` and `*:p-2`: the fixtures and their program ids.
const FIXTURES: [u32; 7] = [16, 17, 29, 39, 40, 22, 37];
const PROGRAMS: [u32; 7] = [18, 19, 31, 43, 44, 24, 41];
/// Node ids run up to this, so the walk keeps meeting deleted and moved nodes again.
const NODES: usize = 14;

/// Deterministic xorshift so a failing sequence replays.
struct Random(u64);

impl Random {
    fn below(&mut self, bound: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        usize::try_from(self.0 % u64::try_from(bound).expect("bound")).expect("index")
    }

    fn one_in(&mut self, chances: usize) -> bool {
        self.below(chances) == 0
    }
}

fn handle(id: usize, generation: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(u64::try_from(id).expect("id")).expect("node"),
        NodeGeneration::new(generation).expect("generation"),
    )
}

/// The tree under test and the generation its next node of each id takes.
struct Walk {
    engine: Engine,
    random: Random,
    generations: [u64; NODES + 1],
}

impl Walk {
    fn new(seed: u64) -> Self {
        let mut engine = Engine::new();
        engine.set_program_environment(ProgramEnvironment {
            hover_capable: Some(true),
            ..ProgramEnvironment::default()
        });
        run(&mut engine, vec![Mutation::CreateRoot { handle: handle(1, 1) }, register(&FIXTURES)])
            .expect("root");
        let random = Random(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        Self { engine, random, generations: [1; NODES + 1] }
    }

    fn node(&mut self) -> HostHandle {
        let id = 1 + self.random.below(NODES);
        handle(id, self.generations[id])
    }

    /// One random edit; the engine refuses one that names an absent node or makes a cycle.
    fn step(&mut self) {
        let (child, parent) = (self.node(), self.node());
        if child == parent {
            return;
        }
        let programs: Vec<u32> = PROGRAMS.into_iter().filter(|_| self.random.one_in(3)).collect();
        let edit = match self.random.below(6) {
            0 | 1 => {
                vec![Mutation::CreateView { handle: child, parent }, attach_to(child, &programs)]
            }
            2 => vec![Mutation::Append { parent, child }],
            3 => vec![Mutation::Delete { handle: child }],
            _ => vec![attach_to(child, &programs)],
        };
        let deletes = matches!(edit[0], Mutation::Delete { .. });
        if self.random.one_in(2) {
            self.report();
        }
        if run(&mut self.engine, edit).is_ok() && deletes {
            let gone: Vec<usize> = (1..=NODES)
                .filter(|id| self.engine.node(handle(*id, self.generations[*id])).is_err())
                .collect();
            for id in gone {
                self.generations[id] += 1;
            }
        }
    }

    /// Reports random evidence, now and then for a node that is not there.
    fn report(&mut self) {
        let mut evidence = Vec::new();
        for id in 1..=NODES {
            if self.random.one_in(3) {
                continue;
            }
            let mut context = StyleLocalVariantContext::new()
                .with_hover(self.random.one_in(5))
                .with_focus(self.random.one_in(6));
            if self.random.one_in(3) {
                context.add_group("").expect("group");
            }
            evidence.push((
                StyleCacheNodeIdentity::new(u64::try_from(id).expect("id"), self.generations[id]),
                context,
            ));
        }
        self.engine.set_style_state_evidence(&evidence).expect("evidence");
    }

    /// What the conditions were fed, what they decided and what the nodes show.
    fn outcome(engine: &Engine) -> String {
        let state = &engine.state;
        let styles: Vec<_> =
            state.nodes.iter().map(|(id, node)| (*id, node.styles.clone())).collect();
        format!("{:#?}\n{styles:#?}", state.program_eval.fed.iter().collect::<Vec<_>>())
    }
}

fn attach_to(node: HostHandle, program_ids: &[u32]) -> Mutation {
    Mutation::AttachPrograms { handle: node, program_ids: program_ids.to_vec(), theme_scope_id: 0 }
}

#[test]
fn incremental_evidence_equals_a_full_reading_on_random_trees() {
    let mut lifted = 0;
    for seed in 1..=40 {
        let mut walk = Walk::new(seed);
        for step in 0..60 {
            walk.step();
            // A container name a restyle resolved is fed by the next pass.
            run(&mut walk.engine, vec![]).expect("settle");
            let mut full = walk.engine.clone();
            full.state.program_eval.topology_stale = true;
            full.state.resolved_styles = std::rc::Rc::default();
            run(&mut full, vec![]).expect("full reading");
            run(&mut full, vec![]).expect("settle");
            assert_eq!(
                Walk::outcome(&walk.engine),
                Walk::outcome(&full),
                "seed {seed}, step {step}"
            );
            lifted += walk.engine.state.program_eval.lifted_states.len();
        }
    }
    assert!(lifted > 0, "some state reached an ancestor");
}
