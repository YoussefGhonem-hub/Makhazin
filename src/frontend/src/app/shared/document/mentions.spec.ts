import { insertMention, mentionQuery, mentionedIds, splitMentions } from './mentions';

describe('comment mentions', () => {
  it('finds the @-query right before the caret', () => {
    expect(mentionQuery('Hi @sa', 6)).toEqual({ query: 'sa', start: 3 });
    expect(mentionQuery('@', 1)).toEqual({ query: '', start: 0 });
    expect(mentionQuery('مرحبا @سا', 9)).toEqual({ query: 'سا', start: 6 });
    expect(mentionQuery('Ask @Test Ow', 12)).toEqual({ query: 'Test Ow', start: 4 });
  });

  it('ignores an @ inside a word and text with no @', () => {
    expect(mentionQuery('mail me at a@b', 14)).toBeNull();
    expect(mentionQuery('no mention here', 15)).toBeNull();
    // The caret moved back before the @.
    expect(mentionQuery('Hi @sara', 2)).toBeNull();
  });

  it('replaces the query with the chosen name and moves the caret after it', () => {
    expect(insertMention('Hi @sa please', 3, 6, 'Sara Ahmed')).toEqual({ text: 'Hi @Sara Ahmed  please', caret: 15 });
  });

  it('sends only the people still named in the text', () => {
    const picked = [
      { id: 'u1', name: 'Sara Ahmed' },
      { id: 'u2', name: 'Omar' },
    ];
    expect(mentionedIds('@Sara Ahmed and @Omar look', picked)).toEqual(['u1', 'u2']);
    expect(mentionedIds('@Sara Ahmed only', picked)).toEqual(['u1']);
    expect(mentionedIds('nobody', picked)).toEqual([]);
  });

  it('splits a comment into text and highlighted names', () => {
    expect(splitMentions('@Sara Ahmed check @Omar.', ['Omar', 'Sara Ahmed'])).toEqual([
      { text: '@Sara Ahmed', mention: true },
      { text: ' check ', mention: false },
      { text: '@Omar', mention: true },
      { text: '.', mention: false },
    ]);
    expect(splitMentions('plain', [])).toEqual([{ text: 'plain', mention: false }]);
  });
});
