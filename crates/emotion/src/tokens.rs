use crate::{Error, Input, MAX_TOKENS};
use candle_core::{Device, Tensor};
use tokenizers::Tokenizer;

// [CLS] history [SEP] target [SEP] in the pinned tokenizer.
const CLS: u32 = 101;
const SEP: u32 = 102;
const SPECIAL_TOKENS: usize = 3;

pub(crate) struct Pair {
    ids: Vec<u32>,
    target_start: usize,
}

impl Pair {
    pub fn encode(tokenizer: &Tokenizer, input: Input<'_>, index: usize) -> Result<Self, Error> {
        let encode = |s: &str| {
            tokenizer
                .encode_fast(s, false)
                .map_err(|_| Error::Tokenize(index))
        };
        let target = encode(input.text)?;
        let room = Self::context_budget(target.get_ids(), index)?;
        if room == 0 || input.context.is_empty() {
            return Ok(Self::from_ids(&[], target.get_ids(), room));
        }
        let history = encode(input.context)?;
        Ok(Self::from_ids(history.get_ids(), target.get_ids(), room))
    }

    fn context_budget(target: &[u32], index: usize) -> Result<usize, Error> {
        if target.is_empty() {
            return Err(Error::Empty(index));
        }
        (MAX_TOKENS - SPECIAL_TOKENS)
            .checked_sub(target.len())
            .ok_or(Error::TooLong(index))
    }

    // Keep the newest context. The target starts segment 1 even with no history.
    fn from_ids(context: &[u32], target: &[u32], room: usize) -> Self {
        let history = &context[context.len().saturating_sub(room)..];
        let mut ids = Vec::with_capacity(history.len() + target.len() + SPECIAL_TOKENS);
        ids.push(CLS);
        ids.extend_from_slice(history);
        ids.push(SEP);
        let target_start = ids.len();
        ids.extend_from_slice(target);
        ids.push(SEP);
        Self { ids, target_start }
    }

    pub fn len(&self) -> usize {
        self.ids.len()
    }
}

pub(crate) struct Batch {
    pub ids: Tensor,
    pub types: Tensor,
    pub mask: Tensor,
}

pub(crate) fn tensors(pairs: &[Pair]) -> Result<Batch, Error> {
    let width = pairs.iter().map(Pair::len).max().ok_or(Error::BatchSize)?;
    let size = pairs.len() * width;
    let mut ids = vec![0u32; size];
    let mut types = vec![0u32; size];
    let mut mask = vec![0u32; size];
    for (row, pair) in pairs.iter().enumerate() {
        let start = row * width;
        let end = start + pair.len();
        ids[start..end].copy_from_slice(&pair.ids);
        types[start + pair.target_start..end].fill(1);
        mask[start..end].fill(1);
    }
    let matrix = |v| Tensor::from_vec(v, (pairs.len(), width), &Device::Cpu);
    Ok(Batch {
        ids: matrix(ids)?,
        types: matrix(types)?,
        mask: matrix(mask)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pair(history: &[u32], target: &[u32], index: usize) -> Result<Pair, Error> {
        Ok(Pair::from_ids(
            history,
            target,
            Pair::context_budget(target, index)?,
        ))
    }

    #[test]
    fn budget_preserves_target_and_recent_context() {
        let p = pair(&[11, 12, 13], &[42; MAX_TOKENS - 5], 0).unwrap();
        assert_eq!(p.len(), MAX_TOKENS);
        assert_eq!(&p.ids[..4], &[101, 12, 13, 102]);
        let full = pair(&[1], &[2; MAX_TOKENS - 3], 0).unwrap();
        assert_eq!(full.target_start, 2);
        assert_eq!(full.len(), MAX_TOKENS);
        assert!(matches!(
            pair(&[], &[1; MAX_TOKENS - 2], 2),
            Err(Error::TooLong(2))
        ));
        assert!(matches!(pair(&[1], &[], 1), Err(Error::Empty(1))));
    }

    #[test]
    fn right_padding_does_not_become_history() {
        let pairs = [
            pair(&[], &[7], 0).unwrap(),
            pair(&[8], &[9, 10], 1).unwrap(),
        ];
        let Batch { ids, types, mask } = tensors(&pairs).unwrap();
        assert_eq!(
            ids.to_vec2::<u32>().unwrap(),
            [[101, 102, 7, 102, 0, 0], [101, 8, 102, 9, 10, 102]]
        );
        assert_eq!(
            types.to_vec2::<u32>().unwrap(),
            [[0, 0, 1, 1, 0, 0], [0, 0, 0, 1, 1, 1]]
        );
        assert_eq!(
            mask.to_vec2::<u32>().unwrap(),
            [[1, 1, 1, 1, 0, 0], [1, 1, 1, 1, 1, 1]]
        );
    }
}
